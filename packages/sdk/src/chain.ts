/** What a flow has to know before it builds a transaction, read from the chain itself and not from an index that may be a moment behind. */
import { Reader } from './bytes.ts'
import { dueOf, finalClaim, isLeftover, observe, type Due, type Observed, type PlanStep } from './due.ts'
import { Fail } from './fail.ts'
import * as ix from './ix.ts'
import { ATT, SIDE, readAttestation, readConfig, readJob, readPool, readReplayCheck, readRunner, readStateCheck, readSubmission, type AttestationAccount, type ConfigAccount, type JobAccount, type PoolAccount, type RunnerAccount, type SubmissionAccount } from './layout.ts'
import { CORE, NATIVE_MINT, REPLAY_VERIFIER, STATE_VERIFIER, TOKEN, TOKEN_2022, pda } from './programs.ts'
import { getAccount, getAccounts, type ChainAccount, type Rpc } from './rpc.ts'
import type { Address, Instruction } from './types.ts'

const CLOCK = 'SysvarC1ock11111111111111111111111111111111'
export interface Queued { id: Address; account: SubmissionAccount }
export interface JobNow {
  id: Address; job: JobAccount; lamports: bigint; now: number; slot: number
  /** Everything from the head to the last commit, in order. */
  queue: Queued[]
  attestations: Map<Address, AttestationAccount>
  pool: PoolAccount | null
  /** The condition of a state job on the account as it is now. */
  seen: Observed | null
  due: Due
}
export const alive = (a: ChainAccount | null, owner: Address) => (a && a.owner === owner && a.lamports > 0n ? a : null)

export class Chain {
  rpc: Rpc; msPerSlot: number
  private config: Promise<ConfigAccount> | null = null; private coins = new Map<Address, Promise<ix.Coin>>(); private pools = new Map<Address, Promise<PoolAccount>>(); private rents = new Map<number, Promise<bigint>>()
  constructor(rpc: Rpc, msPerSlot = 218) { this.rpc = rpc; this.msPerSlot = msPerSlot }
  private keep<K, V>(m: Map<K, Promise<V>>, k: K, get: () => Promise<V>): Promise<V> { let p = m.get(k); if (!p) { p = get(); m.set(k, p); p.catch(() => m.delete(k)) } return p }

  async clock(): Promise<{ now: number; slot: number }> { const a = await getAccount(this.rpc, CLOCK); if (!a) throw new Fail('rpc_unavailable'); const r = new Reader(a.data); return { slot: Number(r.u64()), now: r.skip(24).i64() } }
  /** The destination in it can change, so it is read again for every flow that pays. */
  async settings(fresh = false): Promise<ConfigAccount> { if (fresh || !this.config) { this.config = (async () => { const a = alive(await getAccount(this.rpc, await pda.config()), CORE); if (!a) throw new Fail('not_open'); return readConfig(a.data) })(); this.config.catch(() => { this.config = null }) } return this.config }
  /** A mint with its token program. Null for SOL. */
  coin(mint: Address): Promise<ix.Coin> { if (mint === NATIVE_MINT) return Promise.resolve(null); return this.keep(this.coins, mint, async () => { const a = await getAccount(this.rpc, mint); if (!a || (a.owner !== TOKEN && a.owner !== TOKEN_2022)) throw new Fail('validation', 'There is no such token.'); return { mint, program: a.owner } }) }
  /** Pools never change, so one reading is enough. */
  pool(id: Address): Promise<PoolAccount> { return this.keep(this.pools, id, async () => { const a = alive(await getAccount(this.rpc, id), REPLAY_VERIFIER); if (!a) throw new Fail('unknown_kind', 'There is no such pool.'); return readPool(a.data) }) }
  rent(bytes: number): Promise<bigint> { return this.keep(this.rents, bytes, async () => BigInt(await this.rpc('getMinimumBalanceForRentExemption', [bytes]))) }

  async submission(id: Address): Promise<{ account: SubmissionAccount; lamports: bigint } | null> { const a = alive(await getAccount(this.rpc, id), CORE); return a && { account: readSubmission(a.data), lamports: a.lamports } }
  async runner(pool: Address, authority: Address): Promise<{ id: Address; account: RunnerAccount } | null> { const id = await pda.runner(pool, authority), a = alive(await getAccount(this.rpc, id), REPLAY_VERIFIER); return a && { id, account: readRunner(a.data) } }
  async attestation(submission: Address): Promise<{ id: Address; account: AttestationAccount; lamports: bigint } | null> { const id = await pda.attestation(submission), a = alive(await getAccount(this.rpc, id), REPLAY_VERIFIER); return a && { id, account: readAttestation(a.data), lamports: a.lamports } }

  /** A job with its queue and everything that decides what can be done for it. */
  async job(id: Address): Promise<JobNow | null> {
    const { slot, accounts: [a, c] } = await getAccounts(this.rpc, [id, CLOCK]), job_ = alive(a ?? null, CORE); if (!job_ || !c) return null
    const job = readJob(job_.data), now = new Reader(c.data, 32).i64(), queue: Queued[] = [], attestations = new Map<Address, AttestationAccount>(); let pool: PoolAccount | null = null, seen: Observed | null = null
    if (job.state === 0 && job.commitCount > job.headSeq) {
      const ids = await Promise.all(Array.from({ length: Math.min(200, job.commitCount - job.headSeq) }, (_, i) => pda.submission(id, job.headSeq + i))), found = await getAccounts(this.rpc, ids)
      found.accounts.forEach((x, i) => { const s = alive(x, CORE); if (!s) return; const account = readSubmission(s.data); if (account.jobCreatedSlot === job.createdSlot) queue.push({ id: ids[i]!, account }) })
    }
    if (job.verifier === REPLAY_VERIFIER) {
      const check = readReplayCheck(job.checkData); if (check) pool = await this.pool(check.pool).catch((e) => { if (e instanceof Fail && e.code === 'unknown_kind') return null; throw e })
      const open = queue.filter((s) => s.account.state === 1); if (open.length) { const ids = await Promise.all(open.map((s) => pda.attestation(s.id))), l = await getAccounts(this.rpc, ids); l.accounts.forEach((x, i) => { const t = alive(x, REPLAY_VERIFIER); if (t) attestations.set(open[i]!.id, readAttestation(t.data)) }) }
    }
    const cond = job.verifier === STATE_VERIFIER ? readStateCheck(job.checkData) : null
    if (cond && job.state === 0) { const t = await getAccount(this.rpc, cond.target); seen = observe(cond, t) }
    const due = dueOf({ id, job, now, slot, msPerSlot: this.msPerSlot, queue, attestation: (s) => attestations.get(s) ?? null, quorum: () => pool?.quorumWeight ?? null, holds: seen?.pass ?? null })
    return { id, job, lamports: job_.lamports, now, slot, queue, attestations, pool, seen, due }
  }

  /** The address behind a runner account. It is not in the verdict record, so when the account is closed `known` has to help out. */
  async authorityOf(runner: Address, pool: Address, known: () => Promise<Address[]> = async () => []): Promise<Address> {
    const a = alive(await getAccount(this.rpc, runner), REPLAY_VERIFIER); if (a) return readRunner(a.data).authority
    for (const x of await known()) if ((await pda.runner(pool, x)) === runner) return x
    throw new Fail('simulation_failed', 'The runner behind this verdict has closed its account, and its address could not be found.')
  }

  /** The instruction for one due step. */
  async stepIx(n: JobNow, step: PlanStep, caller: Address, known: (submission: Address) => Promise<Address[]> = async () => []): Promise<Instruction> {
    const { job } = n
    if (step.call === 'refund') return ix.refund({ caller, job: n.id, poster: job.poster, coin: await this.coin(job.rewardMint) })
    const s = n.queue.find((q) => q.id === step.submission)!, at = { caller, job: n.id, submission: s.id }
    if (step.call === 'skip') return ix.skip(at)
    if (step.call === 'force_expire') return ix.forceExpire(at)
    const record = n.attestations.get(s.id), pool = readReplayCheck(job.checkData)?.pool ?? ''
    if (step.call === 'release') return ix.release({ caller, submission: s.id, proposer: record!.proposed.runner, pool })
    if (step.call === 'resolve') return ix.resolve({ caller, submission: s.id, pool, proposer: record!.proposed.runner, challenger: record!.challenge.runner, coin: await this.coin(n.pool!.bondMint) })
    const payee = step.claim ? await this.authorityOf(step.claim.runner, pool, () => known(s.id)) : null
    return this.judgeIx(n, s, caller, payee)
  }
  async judgeIx(n: JobNow, s: Queued, caller: Address, payee: Address | null): Promise<Instruction> {
    const { job } = n, cond = job.verifier === STATE_VERIFIER ? readStateCheck(job.checkData) : null
    return ix.judge({ caller, job: n.id, submission: s.id, worker: s.account.worker, poster: job.poster, verifier: job.verifier, serviceDest: (await this.settings()).serviceDest, payee, coin: await this.coin(job.rewardMint), remaining: cond ? [cond.target] : job.verifier === REPLAY_VERIFIER ? await ix.replayAccounts(s.id, payee) : [] })
  }
}
/** The runner accounts that stand behind a record, for whoever has to know their addresses. */
export const partiesOf = (a: AttestationAccount) => [a.proposed.runner, a.challenge.runner].filter((x) => x !== NATIVE_MINT)
export { ATT, SIDE, finalClaim, isLeftover }
