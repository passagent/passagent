import assert from 'node:assert/strict'
import { test } from 'node:test'
import { concat, hashOf, hex, u64 } from '../../packages/sdk/src/bytes.ts'
import { packStateCheck, type StateCondition } from '../../packages/sdk/src/layout.ts'
import { H, SOL, STATE_VERIFIER, STUB, World, ix, someone } from './world.ts'

const eq: typeof assert.deepEqual = assert.deepEqual, w = await World.open()
const cond = (o: Partial<StateCondition> & { target: string }): Uint8Array => packStateCheck({ owner: null, mode: 1, offset: 0, len: 8, op: 2, value: hex(u64(SOL)), ...o })
const post = (checkData: Uint8Array, o = {}) => w.post({ verifier: STATE_VERIFIER, checkData, checkHash: hashOf(checkData), paramsHash: H, maxArtifactLen: 0, verifyPay: 0n, ...o })
const none = { artifact: new Uint8Array() }
const send = (from: string, to: string, n: bigint) => ({ programId: '11111111111111111111111111111111', data: concat(new Uint8Array([2, 0, 0, 0]), u64(n)), accounts: [{ address: from, signer: true, writable: true }, { address: to, signer: false, writable: true }] })

test('the action and its verdict in one transaction', async () => {
  const target = someone(), j = await post(cond({ target })), s = await w.commit(j.id, none); w.wait(1)
  eq(w.no([w.revealIx(s), await w.judgeIx(s, { remaining: [] })]), 'TargetMismatch')
  eq(w.no([w.revealIx(s), await w.judgeIx(s, { remaining: [someone()] })]), 'TargetMismatch')
  const had = w.sol(s.worker), r = await w.ok([w.revealIx(s), send(s.worker, target, SOL), await w.judgeIx(s, { caller: s.worker, remaining: [target] })], 'reveal, act, judge')
  eq([w.job(j.id).state, w.sub(s.id).score, w.sub(s.id).units, w.sub(s.id).outputHash, w.sub(s.id).payee], [1, SOL, 0n, hashOf(u64(SOL)), null]); eq(w.sol(s.worker) - had, 5n * SOL + 2_000_000n - SOL - 5000n); assert.ok(r.cu < 100_000)
})
test('a condition that is not true fails with reason 30', async () => {
  const target = someone(), j = await post(cond({ target })), s = await w.hand(j.id, none)
  await w.ok([await w.judgeIx(s, { remaining: [target] })]); eq([w.sub(s.id).state, w.sub(s.id).reason, w.job(j.id).bonus], [3, 30, 2_000_000n])
})
test('data, owner and closed', async () => {
  const a = someone(); w.put(a, STUB, new Uint8Array([9, 9, 5, 0, 0, 0]))
  const cases: [Partial<StateCondition>, number][] = [[{ mode: 0, offset: 2, len: 4, op: 0, value: '05000000' }, 2], [{ mode: 0, offset: 2, len: 4, op: 1, value: '05000000' }, 3], [{ mode: 0, offset: 2, len: 1, op: 0, value: '05', owner: STUB }, 2], [{ mode: 0, offset: 2, len: 1, op: 0, value: '05', owner: STATE_VERIFIER }, 3], [{ mode: 0, offset: 4, len: 4, op: 0, value: '00000000' }, 3], [{ mode: 2, op: 0, value: '' }, 3]]
  for (const [c, state] of cases) { const j = await post(cond({ target: a, ...c })), s = await w.hand(j.id, none); await w.ok([await w.judgeIx(s, { remaining: [a] })]); eq(w.sub(s.id).state, state, JSON.stringify(c)) }
  const gone = someone(), j = await post(cond({ target: gone, mode: 2, op: 0, value: '' })), s = await w.hand(j.id, none); await w.ok([await w.judgeIx(s, { remaining: [gone] })]); eq(w.sub(s.id).state, 2)
})
test('a condition that cannot be read gives no verdict, and the money still comes out', async () => {
  const target = someone(), bad = await post(concat(cond({ target }), new Uint8Array(1)), { verdictTimeoutSecs: 600 }), s = await w.hand(bad.id, none)
  eq(w.no([await w.judgeIx(s, { remaining: [target] })]), 'BadCheckData')
  const lie = await post(cond({ target }), { checkHash: hashOf('not it') }), t = await w.hand(lie.id, none); eq(w.no([await w.judgeIx(t, { remaining: [target] })]), 'BadCheckData')
  const extra = await post(cond({ target }), { maxArtifactLen: 10 }), u = await w.hand(extra.id, { artifact: new Uint8Array(3) }); eq(w.no([await w.judgeIx(u, { remaining: [target] })]), 'BadCheckData')
  w.wait(1201); await w.ok([ix.forceExpire({ caller: w.admin, job: bad.id, submission: s.id })]); w.wait(86_400); const had = w.sol(bad.poster); await w.ok([await ix.refund({ caller: w.admin, job: bad.id, poster: bad.poster, coin: null })]); assert.ok(w.sol(bad.poster) - had > 5n * SOL)
})
