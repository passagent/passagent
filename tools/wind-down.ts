/**
 * The orderly end of the beta: no new jobs, every open one goes to its end, all money goes back to whoever it belongs to, and only then are the
 * programs closed, which returns their deposits. `tools/chain.ts wind-down` runs this. It can be run again at any time and goes on where it stopped.
 */
import { Chain } from '../packages/sdk/src/chain.ts'
import { isLeftover } from '../packages/sdk/src/due.ts'
import { asFail } from '../packages/sdk/src/fail.ts'
import * as ix from '../packages/sdk/src/ix.ts'
import { ATT, kindOf, readAttestation, readConfig, readJob, readPool, readReplayCheck, readRunner, readSubmission, readVote, type ConfigAccount, type PoolAccount } from '../packages/sdk/src/layout.ts'
import { CLOSING_SECS, CORE, REPLAY_VERIFIER, pda } from '../packages/sdk/src/programs.ts'
import { getAccount, getProgramAccounts, type Rpc } from '../packages/sdk/src/rpc.ts'
import { Sender, type Signer } from '../packages/sdk/src/send.ts'
import type { Address, Instruction } from '../packages/sdk/src/types.ts'

/** Something that still holds money, or that others may need. */
export interface Left { address: Address; what: string; lamports: bigint; /** When it can move on by itself. Null: nobody can say. */ at: number | null }
interface Step { address: Address; what: string; go: () => Promise<unknown> }
export interface Sweep {
  rpc: Rpc
  /** Signs and pays for the steps. */
  caller: Signer
  /** Runners of our own. Their bonds come back as soon as no job can need them. */
  own: Signer[]
  /** Accounts that are left alone, for good. */
  leave?: Address[]
  send: boolean; say: (t: string) => void; everyMs?: number
}

/** Does all that can be done now, or with `send` off lists it, and says what has to wait. */
export async function sweep(o: Sweep): Promise<{ closedAt: number | null; now: number; did: number; could: string[]; left: Left[] }> {
  const skip = new Set(o.leave ?? []), failed = new Map<Address, string>(); let did = 0
  for (let moved = true; ; ) {
    const { steps, left, closedAt, now } = await look(o, skip)
    if (!o.send || !steps.length || !moved) return { closedAt, now, did, could: steps.map((s) => `${s.what} ${s.address}`), left: [...left, ...steps.filter((s) => failed.has(s.address)).map((s) => ({ address: s.address, what: `${s.what}: ${failed.get(s.address)}`, lamports: 0n, at: null }))] }
    // a few at a time: enough for a node, and what depends on them is looked at again afterwards
    failed.clear(); moved = false
    for (let i = 0; i < steps.length; i += 4) await Promise.all(steps.slice(i, i + 4).map(async (s) => { try { await s.go(); did++; moved = true; o.say(`${s.what} ${s.address}`) } catch (e) { failed.set(s.address, asFail(e).message) } }))
  }
}

async function look(o: Sweep, skip: Set<Address>): Promise<{ steps: Step[]; left: Left[]; closedAt: number | null; now: number }> {
  const { rpc, caller } = o, me = caller.address, chain = new Chain(rpc), sender = new Sender(rpc, o.everyMs ?? 400), steps: Step[] = [], left: Left[] = []
  const [core, replay, { now }, config] = await Promise.all([getProgramAccounts(rpc, CORE), getProgramAccounts(rpc, REPLAY_VERIFIER), chain.clock(), getAccount(rpc, await pda.config())]), settings: ConfigAccount | null = config ? readConfig(config.data) : null, closedAt = settings?.closedAt ?? null
  const of = <T>(l: typeof core, kind: string, read: (d: Uint8Array) => T) => l.accounts.filter((a) => kindOf(a.data) === kind && !skip.has(a.address)).map((a) => ({ id: a.address, lamports: a.lamports, is: read(a.data) }))
  const jobs = of(core, 'job', readJob), subs = of(core, 'submission', readSubmission), atts = of(replay, 'attestation', readAttestation), votes = of(replay, 'vote', readVote), runners = of(replay, 'runner', readRunner), pools = new Map<Address, PoolAccount>(of(replay, 'pool', readPool).map((p) => [p.id, p.is]))
  const send = (ixs: Instruction[]) => sender.send(caller, ixs), wait = (address: Address, what: string, lamports: bigint, at: number | null) => { left.push({ address, what, lamports, at }) }, step = (address: Address, what: string, go: Step['go']) => { steps.push({ address, what, go }) }

  const open = jobs.filter((j) => j.is.state === 0), openAt = new Map(open.map((j) => [j.id, j.is.createdSlot]))
  for (const j of jobs) {
    if (j.is.state === 1) { step(j.id, 'close the paid job', async () => send([await ix.closeJob({ caller: me, poster: j.is.poster, job: j.id })])); continue }
    if (j.is.state !== 0) continue
    const n = await chain.job(j.id); if (!n) continue
    if (n.due.plan.length) step(j.id, `move the job on (${n.due.plan.map((p) => p.kind).join(', ')})`, async () => {
      const ixs = await Promise.all(n.due.plan.map(async (p) => [await chain.stepIx(n, p, me)]))
      // money that cannot reach its worker is no reason to stop: after twice the time the turn moves on without a verdict
      try { await send(sender.pack(me, ixs, 6)[0]!.flat()) } catch (e) { const s = n.queue[0]; if (s?.account.state !== 1) throw e; await send([ix.forceExpire({ caller: me, job: j.id, submission: s.id })]).catch(() => { throw e }) }
    })
    else wait(j.id, 'open job', j.lamports, n.due.next)
  }
  for (const s of subs) if (s.is.state >= 2 || openAt.get(s.is.job) !== s.is.jobCreatedSlot) step(s.id, 'close the submission', () => send([ix.closeSubmission({ caller: me, submission: s.id, worker: s.is.worker, job: s.is.job })]))

  const authorities = new Map(runners.map((r) => [r.id, r.is.authority])), byId = new Map(subs.map((s) => [s.id, s.is]))
  for (const { id, is: a, lamports } of atts) {
    const pool = pools.get(a.pool); if (!pool) { wait(id, 'record of an answer in an unknown pool', lamports, null); continue }
    const at = { caller: me, submission: a.submission, pool: a.pool }, coin = await chain.coin(pool.bondMint), s = byId.get(a.submission), needed = s?.state === 1 && !isLeftover(a, s) && openAt.get(s.job) === s.jobCreatedSlot
    // what an open job waits for, its own steps take care of
    if (needed) continue
    if (a.state === ATT.proposed) { if (now >= a.challengeEndsAt) step(id, 'free the bond behind the answer', async () => send([await ix.release({ ...at, proposer: a.proposed.runner })])); else wait(id, 'answer that can be objected to', lamports, a.challengeEndsAt); continue }
    if (a.state === ATT.challenged) { if (now >= a.voteEndsAt) step(id, 'end the dispute', async () => send([await ix.resolve({ ...at, proposer: a.proposed.runner, challenger: a.challenge.runner, coin })])); else wait(id, 'dispute', lamports, a.voteEndsAt); continue }
    const over = votes.filter((v) => v.is.attestation === id && (a.state === ATT.final ? v.is.round === a.round : v.is.round + 1 === a.round)), won = a.finalSide === 1 ? a.proposed.runner : a.finalSide === 2 ? a.challenge.runner : null
    for (const v of over) {
      const voter = authorities.get(v.is.runner), lost = won && v.is.side !== a.finalSide && v.is.side !== 3, winner = lost ? authorities.get(won) : voter
      if (voter && winner) step(v.id, 'settle the vote', async () => send([await ix.settleVote({ caller: me, pool: a.pool, submission: a.submission, round: v.is.round, voter, winner, coin })])); else wait(v.id, 'vote of a runner that is gone', v.lamports, null)
    }
    if (!over.length) step(id, 'close the record', async () => send([await ix.closeAttestation({ ...at, rentPayer: a.rentPayer, coin })]))
  }

  // Bonds stay as long as a job may still need an answer.
  const busy = new Set(open.flatMap((j) => (j.is.verifier === REPLAY_VERIFIER ? readReplayCheck(j.is.checkData)?.pool ?? [] : []))), end = closedAt === null ? null : closedAt + CLOSING_SECS + 1
  for (const { id, is: r, lamports } of runners) {
    const pool = pools.get(r.pool); if (!pool) continue
    const at = { authority: r.authority, pool: r.pool, coin: await chain.coin(pool.bondMint) }, free = r.bonded - r.locked, mine = o.own.find((x) => x.address === r.authority)
    if (r.unbonding > 0n && now >= r.unbondAt) step(id, 'pay the bond back', async () => send([await ix.withdraw({ ...at, caller: me })]))
    else if (free > 0n && mine) { if (busy.has(r.pool)) wait(id, 'bond of ours, needed by the open jobs', lamports, null); else step(id, 'ask for our bond', async () => sender.send(mine, [await ix.requestUnbond({ authority: r.authority, pool: r.pool, amount: free })])) }
    else if (free > 0n && end !== null && now >= end) step(id, 'send the bond of a runner home', async () => send([await ix.retire({ caller: me, authority: r.authority, pool: r.pool })]))
    else if (r.unbonding > 0n) wait(id, 'bond on its way back', lamports, r.unbondAt)
    else if (free > 0n) wait(id, 'bond of another runner, who can ask for it at any time', lamports, end)
    else if (r.locked > 0n) wait(id, 'bond behind an answer', lamports, null)
    else step(id, 'close the runner account', async () => send([await ix.closeRunner({ ...at, caller: me })]))
  }
  for (const id of skip) { const a = await getAccount(rpc, id); if (a) o.say(`left alone for good: ${id}, ${a.lamports} lamports`) }
  return { steps, left, closedAt, now }
}
