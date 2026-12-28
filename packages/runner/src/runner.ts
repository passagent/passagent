/**
 * The runner: runs the check of every work that is shown in its pools, puts its bond behind the answer, objects to wrong answers of others, votes, and takes every step that is due.
 * DESIGN.md section 11.5. What it does and leaves is policy, nothing here is needed for the rules on chain to hold.
 */
import type { Client } from 'escrow-sdk/client'
import { EMPTY_HASH, base58 } from 'escrow-sdk/bytes'
import { isLeftover } from 'escrow-sdk/due'
import { asFail } from 'escrow-sdk/fail'
import { digestOf, inputHash } from 'escrow-sdk/hash'
import * as ix from 'escrow-sdk/ix'
import { ATT, readAttestation, readJob, readReplayCheck, readRunner, readVote, type AttestationAccount, type RunnerAccount } from 'escrow-sdk/layout'
import { ARTIFACT_GRACE_SECS, CORE, NATIVE_MINT, REPLAY_VERIFIER, SIZE, TIMEOUT_MARGIN_SECS, pda } from 'escrow-sdk/programs'
import { getAccounts, getProgramAccounts } from 'escrow-sdk/rpc'
import type { Signer } from 'escrow-sdk/send'
import type { JobNow, Queued } from 'escrow-sdk/chain'
import type { Address, Verdict } from 'escrow-sdk/types'

export interface RunnerOptions {
  client: Client; signer: Signer
  /** Works in this pool only. Left out: in every pool the address has a bond in. */
  pool?: Address | undefined
  /** Least pay for a check, in lamports. Left out: what new jobs of the front end pay. */
  minVerifyPay?: bigint | undefined
  /** Milliseconds between two looks at the chain. News from the server is looked at sooner. */
  everyMs?: number | undefined
  /** Also takes steps that others could take: skips, verdicts, returns. */
  janitor?: boolean | undefined
  /** Checks that run side by side. */
  runs?: number | undefined
  log?: ((text: string) => void) | undefined
  /** For tests: what to answer instead of the verdict of the run. */
  twist?: ((v: Verdict, submission: Address) => Verdict) | undefined
}
/** One lock to object with and one to vote with stay free. */
const SPARE_LOCKS = 2n
const at = (offset: number, bytes: Uint8Array | Address) => ({ memcmp: { offset, bytes: typeof bytes === 'string' ? bytes : base58(bytes) } })
const short = (a: Address) => `${a.slice(0, 4)}…${a.slice(-4)}`
interface Found { n: JobNow; q: Queued; a: AttestationAccount | null; pool: Address }
/** What a run said. `at` is when an unfinished one is tried again. */
type Answer = { verdict: Verdict } | { missing: 'artifact' | 'other'; at: number; tries: number }

export class Runner {
  o: RunnerOptions; private answers = new Map<Address, Answer>(); private running = new Map<Address, Promise<Answer>>(); private said = new Map<string, number>()
  private on = false; private timer: ReturnType<typeof setTimeout> | null = null; private busy: Promise<void> | null = null; private again = false; private off: (() => void) | null = null
  /** Counters for whoever watches. */
  done = { proposed: 0, challenged: 0, voted: 0, steps: 0, settled: 0, closed: 0, errors: 0 }
  constructor(o: RunnerOptions) { this.o = o }
  private get c() { return this.o.client } private get me() { return this.o.signer.address }
  private log(text: string, key = text) { const now = Date.now(); if (now - (this.said.get(key) ?? 0) < 60_000) return; this.said.set(key, now); if (this.said.size > 2000) this.said.clear(); this.o.log?.(text) }

  start() {
    if (this.on) return; this.on = true
    this.off = this.c.subscribe({ types: ['submission.revealed', 'verdict.proposed', 'verdict.challenged', 'verdict.voted', 'verdict.resolved'] }, () => this.wake(300)); this.wake(0)
  }
  /** Ends the loop after what is under way. */
  async stop() { this.on = false; this.off?.(); if (this.timer) clearTimeout(this.timer); this.timer = null; await this.busy }
  private wake(ms: number) {
    if (!this.on) return
    if (this.busy) { this.again = true; return }
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.again = false; this.busy = this.tick().catch((e: Error) => { this.done.errors++; this.log(`looking at the chain failed: ${asFail(e).message}`) }).then(() => { this.busy = null; this.wake(this.again ? 500 : (this.o.everyMs ?? 15_000)) }) }, ms)
  }

  /** The bonds of this address, by pool. */
  private async bonds(): Promise<Map<Address, RunnerAccount>> {
    const { accounts } = await getProgramAccounts(this.c.rpc, REPLAY_VERIFIER, [{ dataSize: SIZE.runner }, at(44, this.me)]), m = new Map<Address, RunnerAccount>()
    for (const a of accounts) { const r = readRunner(a.data); if (!this.o.pool || this.o.pool === r.pool) m.set(r.pool, r) } return m
  }
  /** One look at everything, and everything that follows from it. */
  async tick(): Promise<void> {
    const [bonds, open] = await Promise.all([this.bonds(), getProgramAccounts(this.c.rpc, CORE, [{ dataSize: SIZE.job }, at(10, Uint8Array.of(0))])])
    if (!bonds.size) this.log(`${this.me} has no bond${this.o.pool ? ' in this pool' : ''}. It only takes steps that are due.`, 'no bond')
    const now = Math.floor(Date.now() / 1000), jobs = open.accounts.flatMap((a) => { const job = readJob(a.data); return job.commitCount > job.headSeq || now > job.deadline ? [{ id: a.address, job }] : [] }).sort((a, b) => a.job.headSince - b.job.headSince), seen: Found[] = [], due: JobNow[] = []
    for (let i = 0; i < jobs.length; i += 8) for (const n of await Promise.all(jobs.slice(i, i + 8).map((j) => this.c.chain.job(j.id).catch(() => null)))) {
      if (!n) continue; if (n.due.plan.length) due.push(n)
      const check = n.job.verifier === REPLAY_VERIFIER ? readReplayCheck(n.job.checkData) : null; if (!check || !n.pool || !bonds.has(check.pool)) continue
      for (const q of n.queue) if (q.account.state === 1) { const a = n.attestations.get(q.id) ?? null; seen.push({ n, q, a: a && !isLeftover(a, q.account) ? a : null, pool: check.pool }) }
    }
    // defence first: what is wrong and about to become final, passes before fails, large rewards before small ones
    const mine = (x: Found, a = x.a!) => { const r = bonds.get(x.pool)!; return [a.proposed, a.challenge].some((c) => c.runner !== NATIVE_MINT && this.idOf.get(c.runner) === r.authority) }
    await this.learn(bonds)
    const byWorth = (x: Found, y: Found) => (x.a!.proposed.status - y.a!.proposed.status) || Number(y.n.job.reward - x.n.job.reward)
    await this.each(seen.filter((x) => x.a?.state === ATT.challenged && x.n.now < x.a.voteEndsAt && !mine(x)), (x) => this.vote(x, bonds))
    await this.each(seen.filter((x) => x.a?.state === ATT.proposed && x.n.now < x.a.challengeEndsAt && !mine(x)).sort(byWorth), (x) => this.look(x, bonds))
    await this.propose(seen, bonds)
    if (this.o.janitor !== false) await this.each(due, (n) => this.step(n))
    await this.tidy(bonds)
    if (this.answers.size > 5000) this.answers.clear()
  }
  /** Runner account to its owner, for the own ones. */
  private idOf = new Map<Address, Address>()
  private async learn(bonds: Map<Address, RunnerAccount>) { if (this.idOf.size >= bonds.size) return; for (const [pool, r] of bonds) this.idOf.set(await pda.runner(pool, r.authority), r.authority) }
  private async each<T>(list: T[], f: (x: T) => Promise<void>) { let i = 0; await Promise.all(Array.from({ length: Math.min(list.length, this.o.runs ?? 2) }, async () => { while (i < list.length) { const x = list[i++]!; try { await f(x) } catch (e) { this.done.errors++; this.log(`${asFail(e).code}: ${asFail(e).message}`) } } })) }
  private free = (r: RunnerAccount, lock: bigint) => (r.bonded - r.locked) / lock

  /** Runs the check of a submission once and keeps the answer. */
  private answer(x: Found): Promise<Answer> {
    const id = x.q.id, have = this.answers.get(id); if (have && ('verdict' in have || Date.now() < have.at)) return Promise.resolve(have)
    let p = this.running.get(id); if (p) return p
    p = this.run(x, have && 'tries' in have ? have.tries : 0).then((a) => { this.answers.set(id, a); return a }).finally(() => { this.running.delete(id) }); this.running.set(id, p); return p
  }
  private async run(x: Found, tries: number): Promise<Answer> {
    const r = await this.c.replaySubmission(x.q.id), later = (missing: 'artifact' | 'other'): Answer => ({ missing, tries: tries + 1, at: Date.now() + Math.min(60_000, 3000 * 2 ** Math.min(tries, 4)) })
    if (r.ok) { const v = this.o.twist ? this.o.twist(r.verdict, x.q.id) : r.verdict; this.log(`${short(x.q.id)}: ${v.status}${v.outputText ? `, "${v.outputText}"` : ''}`); return { verdict: v } }
    const { code, which, text } = r.error
    // nobody can fetch the work: after a while that is an answer of its own
    if (which === 'artifact' && ['blob_missing', 'hash_mismatch', 'too_large'].includes(code)) return later('artifact')
    // the server has not read the block with the reveal yet
    if (code !== 'not_revealed') this.log(`${short(x.q.id)}: the check did not run, ${text}`, `run ${x.q.id}`)
    return later('other')
  }
  /** Fail with reason 20: the bytes behind the hash could not be fetched. */
  private missing(x: Found): Verdict { const { job } = x.n, s = x.q.account, c = { status: 2, reason: 20, score: 0n, units: 0n, outputHash: EMPTY_HASH }; return { status: 'fail', reason: 20, reasonId: 'artifact_missing', score: '0', units: '0', outputHash: EMPTY_HASH, outputText: '', digest: digestOf(job.checkHash, inputHash(job.paramsHash, s.artifactHash, s.seed), c) } }

  private async look(x: Found, bonds: Map<Address, RunnerAccount>) {
    const a = await this.answer(x), claim = x.a!.proposed, said = 'verdict' in a ? a.verdict : a.missing === 'artifact' && claim.status === 1 && x.n.now >= x.q.account.revealedAt + ARTIFACT_GRACE_SECS ? this.missing(x) : null
    if (!said || said.digest === claim.digest) return
    if (this.free(bonds.get(x.pool)!, x.n.pool!.lockAmount) < 1n) return this.log(`${short(x.q.id)}: the answer of another runner is wrong, but there is no free bond to object with`)
    const r = await this.c.challengeVerdict(this.o.signer, { submissionId: x.q.id, verdict: said }); if (r.ok) { this.done.challenged++; bonds.get(x.pool)!.locked += x.n.pool!.lockAmount; this.log(`${short(x.q.id)}: objected to the answer of ${short(claim.runner)}`) } else this.log(`${short(x.q.id)}: objection not sent, ${r.error.text}`)
  }
  private async vote(x: Found, bonds: Map<Address, RunnerAccount>) {
    const key = `voted ${x.q.id} ${x.a!.round}`; if (this.voted.has(key)) return
    const a = await this.answer(x), v = 'verdict' in a ? a.verdict : a.missing === 'artifact' ? this.missing(x) : null; if (!v || this.free(bonds.get(x.pool)!, x.n.pool!.lockAmount) < 1n) return
    const side = v.digest === x.a!.proposed.digest ? 'proposed' : v.digest === x.a!.challenge.digest ? 'challenge' : 'neither', r = await this.c.voteOnDispute(this.o.signer, { submissionId: x.q.id, side })
    if (r.ok || r.error.program === 'AlreadyVoted') this.voted.add(key)
    if (r.ok) { this.done.voted++; bonds.get(x.pool)!.locked += x.n.pool!.lockAmount; this.log(`${short(x.q.id)}: voted, ${side}`) } else if (r.error.program !== 'AlreadyVoted') this.log(`${short(x.q.id)}: vote not sent, ${r.error.text}`)
  }
  private voted = new Set<string>()
  private async propose(seen: Found[], bonds: Map<Address, RunnerAccount>) {
    const least = this.o.minVerifyPay ?? BigInt((await this.c.protocol().catch(() => null))?.defaults.verifyPay ?? 2_000_000), passing = new Set<Address>(), wants: Found[] = []
    for (const x of seen.toSorted((a, b) => a.q.account.seq - b.q.account.seq)) {
      const { job, pool, now } = x.n, check = readReplayCheck(job.checkData)!, claim = x.a?.state === ATT.proposed || x.a?.state === ATT.challenged || x.a?.state === ATT.final ? x.a.proposed : null
      // behind a pass that may stand, a verdict earns nothing
      if (claim) { if (claim.status === 1) passing.add(x.n.id); continue }
      if (passing.has(x.n.id)) continue
      if (job.verifyPay < least) { this.log(`${short(x.n.id)}: pays too little for a check`, `pay ${x.n.id}`); continue }
      if (job.verdictTimeoutSecs < pool!.challengeSecs + pool!.voteSecs + TIMEOUT_MARGIN_SECS || check.fuelLimit > pool!.maxFuel) { this.log(`${short(x.n.id)}: its time or its fuel does not fit this pool`, `fit ${x.n.id}`); continue }
      // no room left for the answer to become final before the turn moves on
      if (now + pool!.challengeSecs >= x.q.account.revealedAt + job.verdictTimeoutSecs) continue
      wants.push(x)
    }
    await this.each(wants.sort((a, b) => a.q.account.revealedAt - b.q.account.revealedAt), async (x) => {
      const r = bonds.get(x.pool)!, lock = x.n.pool!.lockAmount; if (this.free(r, lock) <= SPARE_LOCKS) { this.log(`the bond in ${short(x.pool)} is behind other answers. More work waits.`, `full ${x.pool}`); return }
      r.locked += lock; let sent = false
      try {
        const a = await this.answer(x), v = 'verdict' in a ? a.verdict : a.missing === 'artifact' && x.n.now > x.q.account.revealedAt + ARTIFACT_GRACE_SECS + 5 ? this.missing(x) : null
        if (!v || (v.status === 'fail' && passing.has(x.n.id))) return
        if (v.status === 'pass') passing.add(x.n.id)
        if (x.a && x.a.votesSettled < x.a.voters) await this.settleAll(x.a, x.q.id, x.pool)
        const done = await this.c.postVerdict(this.o.signer, { submissionId: x.q.id, verdict: v }); sent = done.ok
        if (done.ok) { this.done.proposed++; this.log(`${short(x.q.id)}: answered ${v.status}`) } else if (done.error.program !== 'AlreadyProposed') this.log(`${short(x.q.id)}: answer not sent, ${done.error.text}`)
      } finally { if (!sent) r.locked -= lock }
    })
  }
  private async step(n: JobNow) {
    // several runners see the same step: the one that is not first finds it done
    await new Promise((r) => setTimeout(r, Math.random() * 1500))
    const r = await this.c.advanceJob(this.o.signer, n.id); if (r.ok) { this.done.steps += r.value.done.length; this.log(`${short(n.id)}: ${r.value.done.map((d) => d.kind).join(', ')}`, `${n.id} ${r.signatures.at(-1)}`) } else if (r.error.code !== 'nothing_due' && r.error.code !== 'program_error') this.log(`${short(n.id)}: ${r.error.text}`)
  }
  /** Every vote of a round that is over, whoever cast it. The next round, and closing the record, wait for them. */
  private async settleAll(a: AttestationAccount, submission: Address, poolId: Address) {
    const { accounts } = await getProgramAccounts(this.c.rpc, REPLAY_VERIFIER, [{ dataSize: SIZE.vote }, at(12, await pda.attestation(submission))]), pool = await this.c.chain.pool(poolId), coin = await this.c.chain.coin(pool.bondMint)
    for (const x of accounts) {
      const v = readVote(x.data); if (!(a.state === ATT.final ? v.round === a.round : v.round + 1 === a.round)) continue
      const voter = await this.c.chain.authorityOf(v.runner, poolId, async () => []), won = a.finalSide === 1 ? a.proposed.runner : a.finalSide === 2 ? a.challenge.runner : null, lost = won && v.side !== a.finalSide && v.side !== 3
      await this.c.sender.send(this.o.signer, [await ix.settleVote({ caller: this.me, pool: poolId, submission, round: v.round, voter, winner: lost ? await this.c.chain.authorityOf(won, poolId, async () => []) : voter, coin })]); this.done.settled++
    }
  }
  /** Settles what is over and brings deposits back. */
  async tidy(bonds?: Map<Address, RunnerAccount>): Promise<void> {
    const own = bonds ?? (await this.bonds()); if (!own.size) return
    const { accounts } = await getProgramAccounts(this.c.rpc, REPLAY_VERIFIER, [{ dataSize: SIZE.attestation }, at(108, this.me)]), votes: { attestation: Address; round: number }[] = []
    for (const [pool, r] of own) for (const v of (await getProgramAccounts(this.c.rpc, REPLAY_VERIFIER, [{ dataSize: SIZE.vote }, at(44, await pda.runner(pool, r.authority))])).accounts) votes.push(readVote(v.data))
    const over = (a: AttestationAccount, round: number) => (a.state === ATT.final && a.round === round) || (a.state === ATT.none && a.round === round + 1)
    if (votes.length) { const ids = [...new Set(votes.map((v) => v.attestation))], found = (await getAccounts(this.c.rpc, ids)).accounts; await this.each(ids.flatMap((id, i) => { const x = found[i], a = x ? readAttestation(x.data) : null; return a && votes.some((v) => v.attestation === id && over(a, v.round)) ? [a] : [] }), async (a) => { const r = await this.c.claimVoteShare(this.o.signer, a.submission); if (r.ok) { this.done.settled++; this.log(`${short(a.submission)}: vote settled`) } }) }
    await this.each(accounts, async (x) => {
      const a = readAttestation(x.data); if (a.state !== ATT.final && a.state !== ATT.none) return
      const s = await this.c.chain.submission(a.submission); if (s && s.account.state === 1 && !isLeftover(a, s.account)) return
      if (a.votesSettled < a.voters) await this.settleAll(a, a.submission, a.pool)
      const pool = await this.c.chain.pool(a.pool); await this.c.sender.send(this.o.signer, [await ix.closeAttestation({ caller: this.me, submission: a.submission, pool: a.pool, rentPayer: a.rentPayer, coin: await this.c.chain.coin(pool.bondMint) })]); this.done.closed++; this.log(`${short(a.submission)}: record closed`)
    })
  }
}
