/** The end of the beta with the real tool on the real programs: `sweep` of tools/wind-down.ts against a chain in memory whose clock can be moved. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspect } from 'node:util'
import { getTransactionDecoder } from '@solana/kit'
import { FailedTransactionMetadata } from 'litesvm'
import { base64, unbase64 } from '../../packages/sdk/src/bytes.ts'
import type { Rpc } from '../../packages/sdk/src/rpc.ts'
import type { Signer } from '../../packages/sdk/src/send.ts'
import { keySigner, signatureOf } from '../../packages/sdk/src/tx.ts'
import type { Address } from '../../packages/sdk/src/types.ts'
import { newKey } from '../../tools/chain.ts'
import { sweep } from '../../tools/wind-down.ts'
import { CORE, REPLAY_VERIFIER, SOL, World, ix, pda } from './world.ts'

const eq: typeof assert.deepEqual = assert.deepEqual, LOCK = SOL / 10n, DAY = 86_400
/** A node on top of the world: what the tool asks, and nothing else. */
function node(w: World, known: Set<Address>): Rpc {
  const context = () => ({ slot: Number(w.slot) }), show = (a: Address) => { const x = w.svm.getAccount(a as never) as any; return x.exists && x.lamports > 0n ? { owner: x.programAddress, lamports: Number(x.lamports), executable: x.executable, data: [base64(new Uint8Array(x.data)), 'base64'] } : null }
  const last = new Map<string, unknown>()
  return async (method, params: any[] = []): Promise<any> => {
    const [a] = params
    if (method === 'getAccountInfo') return { context: context(), value: show(a) }
    if (method === 'getMultipleAccounts') return { context: context(), value: a.map(show) }
    if (method === 'getProgramAccounts') return { context: context(), value: [...known].flatMap((pubkey) => { const account = show(pubkey); return account?.owner === a ? [{ pubkey, account }] : [] }) }
    if (method === 'getLatestBlockhash') { w.svm.expireBlockhash(); return { value: { blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: 1e9 } } }
    if (method === 'getRecentPrioritizationFees') return []
    if (method === 'getBlockHeight' || method === 'getSlot') return Number(w.slot)
    const tx = () => getTransactionDecoder().decode(unbase64(a))
    if (method === 'simulateTransaction') { const r = w.svm.simulateTransaction(tx() as never) as any, bad = r instanceof FailedTransactionMetadata, meta = r.meta(); return { value: { err: bad ? { InstructionError: [0, 'x'] } : null, logs: meta.logs(), unitsConsumed: Number(meta.computeUnitsConsumed()) } } }
    if (method === 'sendTransaction') { const r = w.svm.sendTransaction(tx() as never), bad = r instanceof FailedTransactionMetadata, meta = (bad ? r.meta() : r) as any, id = signatureOf(unbase64(a)); last.set(id, { slot: Number(w.slot), err: bad ? { InstructionError: [0, 'x'] } : null, confirmationStatus: 'confirmed', logs: meta.logs() }); return id }
    if (method === 'getSignatureStatuses') return { value: [last.get(a[0]) ?? null] }
    if (method === 'getTransaction') { const t = last.get(a) as any; return t ? { slot: t.slot, blockTime: w.now, meta: { err: t.err, logMessages: t.logs } } : null }
    throw new Error(`the tool asked ${method}`)
  }
}
async function stage() {
  const w = await World.open(), known = new Set<Address>([await pda.config()]), key = async () => { const s = await keySigner(await newKey()); w.svm.airdrop(s.address as never, 1000n * SOL as never); return s }
  const [boss, r1, r2] = await Promise.all([key(), key(), key()]) as [Signer, Signer, Signer], add = <T extends { id: Address }>(x: T) => { known.add(x.id); return x }
  const run = (o: { send?: boolean; leave?: Address[] } = {}) => sweep({ rpc: node(w, known), caller: boss, own: [r1, r2], send: true, say: () => {}, everyMs: 1, ...o })
  const bond = async (who: Address, pool: { id: Address; coin: ix.Coin }, amount = SOL) => { if (pool.coin) await w.fund(who, pool.coin, amount); await w.ok([await ix.bond({ authority: who, pool: pool.id, coin: pool.coin, amount })]); return add({ id: await pda.runner(pool.id, who), authority: who }) }
  const left = () => [...known].filter((a) => { const d = w.data(a); return d && ![140].includes(d.length) && ![CORE, REPLAY_VERIFIER].includes(a) })
  const stop = async () => { await w.ok([await ix.setClosed({ authority: w.admin, closed: true })]) }
  const say = async (name: 'propose' | 'challenge', pool: Address, who: Address, s: { id: Address; job: Address } & Parameters<World['claim']>[0], v = {}) => { await w.ok([await ix[name]({ authority: who, job: s.job, submission: s.id, pool, ...w.claim(s, v) })]); add({ id: await pda.attestation(s.id) }) }
  return { w, known, boss, r1, r2, add, run, bond, left, stop, say }
}

test('wind-down: everybody gets their own back, in every coin, and nothing is left', async () => {
  const { w, boss, r1, r2, add, run, bond, left, stop, say } = await stage(), coin = w.mint(), P = add(await w.pool({ quorumWeight: LOCK })), Q = add(await w.pool({ coin, quorumWeight: LOCK }))
  const other = w.rich(); await bond(r1.address, P); await bond(r2.address, P); const third = await bond(other, P), tokens = await bond(w.rich(), Q)
  const poster = w.rich(), had = w.sol(poster); await w.fund(poster, coin, 50n * SOL)
  // one paid and never closed, one with an open answer, one in a dispute, one with work nobody answers, one in tokens, one nobody touches
  const paid = add(await w.post({ poster })), won = add(await w.hand(paid.id)); await w.ok([await w.judgeIx(won)])
  const asked = add(await w.replayJob(P.id, { poster })), a = add(await w.hand(asked.id)); await say('propose', P.id, r1.address, a)
  const fought = add(await w.replayJob(P.id, { poster })), f = add(await w.hand(fought.id)); await say('propose', P.id, r1.address, f); await say('challenge', P.id, r2.address, f, { status: 2 }); await w.ok([await ix.vote({ authority: other, pool: P.id, submission: f.id, round: 0, side: 1 })]); add({ id: await pda.vote(await pda.attestation(f.id), 0, third.id) })
  const quiet = add(await w.replayJob(P.id, { poster })); add(await w.hand(quiet.id)); add(await w.commit(quiet.id)); const inTokens = add(await w.post({ poster, coin, reward: 5n * SOL })), idle = add(await w.post({ poster, deadline: w.now + 80 * DAY }))
  assert.ok(inTokens.id && idle.id)

  // a look sends nothing
  const before = w.sol(boss.address), look = await run({ send: false }); eq(look.closedAt, null); eq(look.did, 0); assert.ok(look.could.some((x) => x.startsWith('close the paid job')) && look.left.some((x) => x.what === 'open job')); eq(w.sol(boss.address), before)

  await stop(); const one = await run(); eq(w.data(paid.id), null); eq(w.data(won.id), null); assert.ok(w.data(idle.id)); assert.ok(one.left.filter((x) => x.what === 'bond of ours, needed by the open jobs').length === 2); assert.ok(one.left.every((x) => x.at !== null || /needed/.test(x.what)), inspect(one.left))
  const w1 = w.sol(a.worker), w2 = w.sol(f.worker); w.wait(301); await run(); eq([w.data(asked.id), w.data(fought.id)], [null, null]); assert.ok(w.sol(a.worker) - w1 > asked.reward && w.sol(f.worker) - w2 > fought.reward, 'both answers stood, both workers were paid')
  w.wait(8 * DAY, 2_000_000n); await run(); await run(); eq(w.data(quiet.id), null, 'the reward of work nobody answered is back'); eq(w.data(inTokens.id), null); eq(await w.held(poster, coin), 50n * SOL)
  // with the last job that may need them gone, our bonds are on their way. The one of the stranger stays the stranger's
  const mid = await run(); eq(mid.left.map((x) => x.what).filter((x) => /ours/.test(x)), []); assert.ok(mid.left.some((x) => x.address === third.id && /another runner/.test(x.what)))
  w.wait(360); await run(); eq(w.data(await pda.runner(P.id, r1.address)), null); assert.ok(w.data(third.id)); assert.ok(w.data(idle.id))
  w.wait(73 * DAY, 1000n); await run(); eq(w.data(idle.id), null, 'the last job is over')
  const then = await run(); eq(then.left.map((x) => x.address).sort(), [third.id, tokens.id].sort()); eq(then.left.every((x) => x.at === one.closedAt! + 97 * DAY + 1), true)
  const o1 = w.sol(other), t1 = await w.held(tokens.authority, coin); w.wait(97 * DAY + 1 - (w.now - one.closedAt!), 1000n); await run(); w.wait(360); const end = await run()
  eq(end.left, []); eq(end.could, []); eq(left().filter((x) => x !== P.id && x !== Q.id), []); assert.ok(w.sol(other) - o1 > SOL - LOCK); eq((await w.held(tokens.authority, coin)) - t1, SOL)
  // the poster is out of three rewards with their service share, the pay of two answers and six signatures, and got the deposit of the work that was never shown
  eq(had - w.sol(poster), 3n * (paid.reward + paid.reward / 100n) + 2n * paid.verifyPay + 6n * 5000n - paid.commitDeposit)
})
test('wind-down: a job that cannot end holds everything up, until it is left out by name', async () => {
  const { w, add, run, stop } = await stage(), judge = w.rich(), coin = w.mint(undefined, [], judge), poster = w.rich(); await w.fund(poster, coin, SOL); const j = add(await w.post({ poster, coin, reward: SOL / 2n })); await stop()
  await w.ok([{ programId: coin.program, data: new Uint8Array([10]), accounts: [{ address: await w.tokens(j.id, coin), signer: false, writable: true }, { address: coin.mint, signer: false, writable: false }, { address: judge, signer: true, writable: false }] }]); w.wait(4 * DAY + 5); const r = await run(); eq(r.did, 0); eq(r.left.length, 1); eq(r.left[0]!.address, j.id); assert.match(r.left[0]!.what, /refund/); assert.ok(w.data(j.id))
  eq((await run({ leave: [j.id] })).left, [])
})
