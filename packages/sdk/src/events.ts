/** Events of the programs. Anchor writes them into the log as `Program data: <base64>`: 8 bytes that name the event, then its fields. DESIGN.md section 11.3. */
import { Reader, equal, hex, sha256, unbase64, utf8 } from './bytes.ts'
import { CORE, NATIVE_MINT, REPLAY_VERIFIER } from './programs.ts'
import type { Address } from './types.ts'

type Kind = 'key' | 'opt' | 'h32' | 'h32?' | 'u8' | 'u16' | 'u32' | 'u64' | 'i64' | 'bool' | 'vec'
type Fields = readonly (readonly [name: string, kind: Kind])[]
const verdict: Fields = [['submission', 'key'], ['job', 'key'], ['pool', 'key'], ['runner', 'key'], ['round', 'u32'], ['digest', 'h32'], ['status', 'u8'], ['reason', 'u16'], ['score', 'u64'], ['units', 'u64'], ['outputHash', 'h32']]
const judged: Fields = [['job', 'key'], ['submission', 'key'], ['worker', 'key'], ['seq', 'u32'], ['digest', 'h32'], ['reason', 'u16'], ['score', 'u64'], ['units', 'u64'], ['outputHash', 'h32'], ['payee', 'opt']]
/** Struct name in the program, event type of the interface, fields in order. */
export const EVENTS: readonly (readonly [struct: string, type: string, program: Address, fields: Fields])[] = [
  ['JobCreated', 'job.created', CORE, [['job', 'key'], ['poster', 'key'], ['nonce', 'u64'], ['createdSlot', 'u64'], ['verifier', 'key'], ['rewardMint', 'key'], ['reward', 'u64'], ['serviceAmount', 'u64'], ['verifyPay', 'u64'], ['commitDeposit', 'u64'], ['deadline', 'i64'], ['verdictTimeoutSecs', 'u32'], ['maxArtifactLen', 'u32'],
    ['checkHash', 'h32'], ['paramsHash', 'h32'], ['metaHash', 'h32'], ['parent', 'opt'], ['onlyWorker', 'opt'], ['checkData', 'vec']]],
  ['SubmissionCommitted', 'submission.committed', CORE, [['job', 'key'], ['submission', 'key'], ['worker', 'key'], ['seq', 'u32'], ['commitSlot', 'u64'], ['commitment', 'h32'], ['deposit', 'u64']]],
  ['SubmissionRevealed', 'submission.revealed', CORE, [['job', 'key'], ['submission', 'key'], ['worker', 'key'], ['seq', 'u32'], ['artifactHash', 'h32'], ['artifactLen', 'u32'], ['seed', 'h32']]],
  ['SubmissionAbandoned', 'submission.abandoned', CORE, [['job', 'key'], ['submission', 'key'], ['seq', 'u32'], ['deposit', 'u64']]],
  ['SubmissionPassed', 'submission.passed', CORE, judged],
  ['SubmissionFailed', 'submission.failed', CORE, judged],
  ['SubmissionUnjudged', 'submission.unjudged', CORE, [['job', 'key'], ['submission', 'key'], ['seq', 'u32'], ['forced', 'bool']]],
  ['JobPaid', 'job.paid', CORE, [['job', 'key'], ['submission', 'key'], ['worker', 'key'], ['reward', 'u64'], ['mint', 'key'], ['bonus', 'u64'], ['digest', 'h32']]],
  ['JobReturned', 'job.returned', CORE, [['job', 'key'], ['poster', 'key'], ['reward', 'u64'], ['mint', 'key'], ['bonus', 'u64']]],
  ['JobClosed', 'job.closed', CORE, [['job', 'key'], ['returned', 'u64']]],
  ['SubmissionClosed', 'submission.closed', CORE, [['job', 'key'], ['submission', 'key'], ['worker', 'key'], ['returned', 'u64']]],
  ['VerdictProposed', 'verdict.proposed', REPLAY_VERIFIER, [...verdict, ['challengeEndsAt', 'i64']]],
  ['VerdictChallenged', 'verdict.challenged', REPLAY_VERIFIER, [...verdict, ['voteEndsAt', 'i64']]],
  ['VerdictVoted', 'verdict.voted', REPLAY_VERIFIER, [['submission', 'key'], ['job', 'key'], ['pool', 'key'], ['runner', 'key'], ['round', 'u32'], ['side', 'u8'], ['weight', 'u64']]],
  ['VerdictResolved', 'verdict.resolved', REPLAY_VERIFIER, [['submission', 'key'], ['job', 'key'], ['pool', 'key'], ['round', 'u32'], ['outcome', 'u8'], ['finalDigest', 'h32?']]],
  ['RunnerBonded', 'runner.bonded', REPLAY_VERIFIER, [['pool', 'key'], ['runner', 'key'], ['authority', 'key'], ['amount', 'u64']]],
  ['RunnerUnbonding', 'runner.unbonding', REPLAY_VERIFIER, [['pool', 'key'], ['runner', 'key'], ['authority', 'key'], ['amount', 'u64'], ['availableAt', 'i64']]],
  ['RunnerWithdrawn', 'runner.withdrawn', REPLAY_VERIFIER, [['pool', 'key'], ['runner', 'key'], ['authority', 'key'], ['amount', 'u64']]],
  ['PoolCreated', 'pool.created', REPLAY_VERIFIER, [['pool', 'key'], ['creator', 'key'], ['bondMint', 'key'], ['lockAmount', 'u64'], ['challengeSecs', 'u32'], ['voteSecs', 'u32'], ['unbondDelaySecs', 'u32'], ['quorumWeight', 'u64'], ['maxFuel', 'u64'], ['engineId', 'h32'], ['slashToPartyBps', 'u16']]],
]
export const OUTCOMES = ['none', 'unchallenged', 'proposed_stands', 'challenge_wins', 'both_wrong', 'undecided'] as const
export const SIDES = ['none', 'proposed', 'challenge', 'neither'] as const
const known = EVENTS.map(([struct, type, program, fields]) => ({ tag: sha256(utf8(`event:${struct}`)).slice(0, 8), type, program, fields }))

/** 64 bit numbers become decimal strings, hashes hex, keys base58, `opt` null for "none". `status`, `side` and `outcome` become words. */
export interface ProgramEvent { type: string; data: Record<string, unknown> }
export function decodeEvent(program: Address, bytes: Uint8Array): ProgramEvent | null {
  const e = known.find((k) => k.program === program && equal(k.tag, bytes.subarray(0, 8))); if (!e) return null
  const r = new Reader(bytes, 8), data: Record<string, unknown> = {}
  try {
    for (const [name, kind] of e.fields) {
      if (kind === 'opt') { const k = r.key(); data[name] = k === NATIVE_MINT ? null : k }
      else if (kind === 'h32?') { const h = r.h32(); data[name] = /^0+$/.test(h) ? null : h }
      else if (kind === 'u64') data[name] = r.u64().toString()
      else if (kind === 'bool') data[name] = r.u8() === 1
      else if (kind === 'vec') data[name] = hex(r.vec())
      else data[name] = r[kind]()
    }
  } catch { return null }
  if ('status' in data) data.status = data.status === 1 ? 'pass' : 'fail'
  if ('side' in data) data.side = SIDES[data.side as number] ?? 'none'
  if ('outcome' in data) data.outcome = OUTCOMES[data.outcome as number] ?? 'none'
  return { type: e.type, data }
}
/** The events of one transaction, in order. The log says which program is speaking, so a stranger's program cannot write an event for ours. */
export function eventsOf(logs: readonly string[]): ProgramEvent[] {
  const stack: Address[] = [], out: ProgramEvent[] = []
  for (const l of logs) {
    const go = /^Program (\w{32,44}) invoke \[\d+\]$/.exec(l); if (go) { stack.push(go[1]!); continue }
    if (/^Program \w{32,44} (success|failed)/.test(l)) { stack.pop(); continue }
    const at = stack.at(-1); if (!at || !l.startsWith('Program data: ')) continue
    try { const e = decodeEvent(at, unbase64(l.slice(14).split(' ')[0]!)); if (e) out.push(e) } catch { /* not ours */ }
  }
  return out
}
