/**
 * What anybody could do for a job right now, found by going through the checks of DESIGN.md sections 4.4 and 6.2 on the accounts as they are.
 * Pure: the index of the server, the SDK without a server and the runner ask the same question here.
 */
import { le, unle } from './bytes.ts'
import { ATT, SIDE, type AttestationAccount, type Claim, type JobAccount, type StateCondition, type SubmissionAccount } from './layout.ts'
import { FORCE_EXPIRE_FACTOR, HEAD_WAIT_SECS, REPLAY_VERIFIER, REVEAL_SLOTS, STATE_VERIFIER, SYSTEM } from './programs.ts'
import type { Address, DueStep } from './types.ts'

/* ---- the condition of a state check ---- */

/** An account as a condition sees it. One that does not exist has no lamports, no data and belongs to the system program. */
export interface Seen { owner: Address; lamports: bigint; data: Uint8Array }
export interface Observed { pass: boolean; bytes: Uint8Array; score: bigint }
/** DESIGN.md section 5, "Exact cases". */
export function observe(c: StateCondition, account: Seen | null): Observed {
  const a = account ?? { owner: SYSTEM, lamports: 0n, data: new Uint8Array(0) }, right = c.owner === null || c.owner === a.owner
  const bytes = c.mode === 0 ? (right && c.offset + c.len <= a.data.length ? a.data.slice(c.offset, c.offset + c.len) : new Uint8Array(0)) : le(a.lamports, 8)
  const score = unle(bytes.subarray(0, 8))
  if (c.mode === 2) return { pass: a.lamports === 0n, bytes, score }
  if (!right || !bytes.length) return { pass: false, bytes, score }
  const x = unle(bytes), y = BigInt(`0x${(c.value.match(/../g) ?? []).reverse().join('') || '0'}`)
  return { pass: [x === y, x !== y, x >= y, x <= y][c.op] ?? false, bytes, score }
}

/* ---- the verdict of a replay check ---- */

export type Outcome = 'proposed_stands' | 'challenge_wins' | 'both_wrong' | 'undecided'
/** How a vote ends that is counted now. `side` as in the account: 0 undecided, 1 the proposal, 2 the challenge, 3 neither. */
export function countVotes(v: { votesProposed: bigint; votesChallenge: bigint; votesNeither: bigint }, quorum: bigint): { side: number; outcome: Outcome } {
  const w = [v.votesProposed, v.votesChallenge, v.votesNeither] as const
  if (w[0] + w[1] + w[2] >= quorum) for (const [i, x] of w.entries()) if (w.every((y, k) => k === i || x > y)) return { side: i + 1, outcome: (['proposed_stands', 'challenge_wins', 'both_wrong'] as const)[i]! }
  return { side: 0, outcome: 'undecided' }
}
/** The claim `verdict_v1` answers with now, or null while it says pending. */
export function finalClaim(a: AttestationAccount | null, now: number): Claim | null {
  if (!a) return null
  if (a.state === ATT.proposed) return now >= a.challengeEndsAt ? a.proposed : null
  return a.state === ATT.final ? (a.finalSide === SIDE.challenge ? a.challenge : a.proposed) : null
}
/** A record that was made for an earlier submission at the same address says nothing about this one. */
export const isLeftover = (a: AttestationAccount, s: Pick<SubmissionAccount, 'commitSlot'>) => a.submissionCommitSlot !== s.commitSlot

/* ---- the steps ---- */

/** A due step with what a transaction for it needs to know. */
export interface PlanStep extends DueStep {
  call: 'skip' | 'judge' | 'force_expire' | 'release' | 'resolve' | 'refund'
  submission: Address | null; seq: number | null
  /** The claim that `judge` acts on, for a replay job. Its runner's authority receives the verify pay. */
  claim: Claim | null
  /** How the submission or the job ends with this step. Null: it does not, or nobody can say yet. */
  ends: 'passed' | 'failed' | 'unjudged' | 'abandoned' | 'returned' | null
}
export interface DueInput {
  id: Address; job: JobAccount; now: number; slot: number; msPerSlot: number
  /** The submissions that are not settled, first in line first. */
  queue: { id: Address; account: SubmissionAccount }[]
  /** The verdict record as it is on chain, null when there is none. Leftovers are sorted out here. */
  attestation: (submission: Address) => AttestationAccount | null
  quorum: (pool: Address) => bigint | null
  /** The condition of a state job on the account as it is now. Null: not known here. */
  holds?: boolean | null
  /** True when the reward cannot reach the worker, because the issuer froze its token account. */
  stuck?: (submission: Address) => boolean
}
export interface Due { plan: PlanStep[]; due: DueStep[]; waitingFor: string | null; /** Unix time at which the answer changes by itself, as far as it can be told. */ next: number | null }

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "28 Dec, 14:05 UTC" */
export const clock = (t: number) => { const d = new Date(t * 1000), two = (n: number) => String(n).padStart(2, '0'); return `${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC` }

export function dueOf(x: DueInput): Due {
  const { job, now, slot } = x, plan: PlanStep[] = [], T = job.verdictTimeoutSecs
  const end = (waitingFor: string | null = null, next: number | null = null): Due => ({ plan, due: plan.map(({ kind, target, text }) => ({ kind, target, text })), waitingFor: plan.length ? null : waitingFor, next })
  if (job.state !== 0) return end()
  let first = true
  for (const { id, account: s } of x.queue) {
    const step = (kind: string, call: PlanStep['call'], text: string, ends: PlanStep['ends'], claim: Claim | null = null) => { plan.push({ kind, target: id, text, call, submission: id, seq: s.seq, claim, ends }) }
    if (s.state === 0) {
      const last = Number(s.commitSlot) + REVEAL_SLOTS
      if (slot <= last) { const at = Math.ceil(now + ((last + 1 - slot) * x.msPerSlot) / 1000); return end(`Waiting for the agent to show the work behind its hash. It has until about ${clock(at)}.`, at) }
      step('skip_abandoned', 'skip', 'The next in line never showed its work. Its turn can be skipped.', 'abandoned'); first = false; continue
    }
    const expires = s.revealedAt + T, forced = Math.max(s.revealedAt + FORCE_EXPIRE_FACTOR * T, (first ? job.headSince : now) + HEAD_WAIT_SECS)
    // `forced` is exclusive on one side: now > revealed_at + 2 T and now >= head_since + 600
    const force = now > s.revealedAt + FORCE_EXPIRE_FACTOR * T && now >= (first ? job.headSince : now) + HEAD_WAIT_SECS
    if (job.verifier === STATE_VERIFIER) {
      const ends = x.holds === undefined || x.holds === null ? null : x.holds ? 'passed' : 'failed'
      step('judge', 'judge', ends === 'passed' ? 'The condition holds. The reward can go to the agent.' : ends === 'failed' ? 'The condition does not hold. The next in line can be judged.' : 'The chain can be asked for the verdict.', ends)
      if (ends !== 'failed') return end()
      first = false; continue
    }
    if (job.verifier !== REPLAY_VERIFIER || x.stuck?.(id)) {
      if (!force) return end(`${job.verifier === REPLAY_VERIFIER ? 'The reward cannot reach the agent, because its token account is frozen' : 'This site cannot ask the verifier of this job'}. The turn can move on from ${clock(forced)}.`, forced + 1)
      step('force_expire', 'force_expire', 'No answer came in twice the time. The turn can move on.', 'unjudged'); first = false; continue
    }
    const found = x.attestation(id), a = found && !isLeftover(found, s) ? found : null
    let claim = finalClaim(a, now)
    if (a && a.state === ATT.challenged && now >= a.voteEndsAt) {
      const q = x.quorum(a.pool), side = q === null ? 0 : countVotes(a, q).side
      step('resolve_dispute', 'resolve', 'The vote has ended. The result can be settled.', null)
      claim = side === SIDE.proposed ? a.proposed : side === SIDE.challenge ? a.challenge : null
    }
    if (claim) {
      const pass = claim.status === 1
      step('judge', 'judge', pass ? 'The result is final. The reward can go to the agent.' : 'The result is final. The next in line can be judged.', pass ? 'passed' : 'failed', claim)
      if (a!.state === ATT.proposed) step('resolve_dispute', 'release', 'Nobody objected. The bond behind the answer can be free again.', null)
      if (pass) return end()
      first = false; continue
    }
    if (now > expires) { step('expire_verdict', 'judge', 'No answer came in time. The turn can move on.', 'unjudged'); first = false; continue }
    if (plan.length) return end()
    if (a?.state === ATT.proposed) return end(`A runner has answered. Anyone can object until ${clock(a.challengeEndsAt)}.`, Math.min(a.challengeEndsAt, expires + 1))
    if (a?.state === ATT.challenged) return end(`Two runners gave different answers. The others can vote until ${clock(a.voteEndsAt)}.`, Math.min(a.voteEndsAt, expires + 1))
    return end(`Waiting for a runner to run the check. Without an answer the turn can move on after ${clock(expires)}.`, expires + 1)
  }
  if (now > job.deadline) { plan.push({ kind: 'refund', target: x.id, text: 'Nobody passed. The reward can go back to the poster.', call: 'refund', submission: null, seq: null, claim: null, ends: 'returned' }); return end() }
  return end(`Waiting for work to come in. If nobody passes, the reward can go back after ${clock(job.deadline)}.`, job.deadline + 1)
}
