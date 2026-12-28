import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failOf } from '../src/fail.ts'
import { RpcDown, RpcError, createRpc } from '../src/rpc.ts'

const says = (...l: [status: number, body?: object, after?: string][]) => { const asked: string[] = []; return { asked, fetch: (async (u: string) => { asked.push(u); const [status, body, after] = l[Math.min(asked.length, l.length) - 1]!; return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...(body ?? { result: 'yes' }) }), { status, headers: after ? { 'retry-after': after } : {} }) }) as unknown as typeof fetch } }

test('a node that is asked too often is asked again when it says so', async () => {
  const n = says([429, {}, '0.05'], [429, {}, '0.05'], [429, {}, '0.05'], [200]), t = Date.now(); assert.equal(await createRpc('often', n)('x'), 'yes'); assert.equal(n.asked.length, 4); assert.ok(Date.now() - t >= 750)
})
test('patience ends, and what is said then names the reason', async () => {
  const n = says([429, {}, '10']), t = Date.now(); await assert.rejects(createRpc('patient', { ...n, patienceMs: 5000 })('getSlot'), (e) => e instanceof RpcDown && /getSlot: HTTP 429/.test(e.message)); assert.equal(n.asked.length, 1); assert.ok(Date.now() - t < 1000)
})
test('another node is asked before anybody waits', async () => {
  const n = says([429, {}, '10'], [200]), t = Date.now(); assert.equal(await createRpc(['full', 'b'], n)('x'), 'yes'); assert.deepEqual(n.asked, ['full', 'b']); assert.ok(Date.now() - t < 500)
  // The full one is left alone until its ten seconds are over.
  assert.equal(await createRpc(['full', 'b'], n)('x'), 'yes'); assert.deepEqual(n.asked, ['full', 'b', 'b'])
})
test('a node that fails gets a second chance, a no is a no, and one that is behind is quoted', async () => {
  const a = says([503], [200]); assert.equal(await createRpc('a', a)('x'), 'yes'); assert.equal(a.asked.length, 2)
  const b = says([200, { error: { code: -32602, message: 'wrong' } }]); await assert.rejects(createRpc('a', b)('x'), (e) => e instanceof RpcError && e.code === -32602); assert.equal(b.asked.length, 1)
  const c = says([200, { error: { code: -32005, message: 'behind' } }]); await assert.rejects(createRpc('a', c)('x'), (e) => e instanceof RpcError && e.message === 'behind'); assert.equal(c.asked.length, 2)
  const d = says([500]); await assert.rejects(createRpc(['a', 'b'], d)('x'), RpcDown); assert.equal(d.asked.length, 4)
})

test('a node that does not serve a question is not the last word on it', async () => {
  const no = { error: { code: -32602, message: 'needs a personal token' } }, n = says([403, no], [200], [200]), rpc = createRpc(['closed', 'b'], n)
  assert.equal(await rpc('getProgramAccounts'), 'yes'); assert.equal(await rpc('getProgramAccounts'), 'yes'); assert.deepEqual(n.asked, ['closed', 'b', 'b'])
  assert.equal(await rpc('getSlot'), 'yes'); assert.equal(n.asked.at(-1), 'closed')
  // When none serves it, that is the answer, and it is said at once. They are asked again the next time.
  const all = says([403, no]), t = Date.now(), alone = createRpc('alone', all); for (const k of [1, 2]) { await assert.rejects(alone('getProgramAccounts'), (e) => e instanceof RpcError && /personal token/.test(e.message)); assert.equal(all.asked.length, k) }
  assert.ok(Date.now() - t < 500)
})
test('a list of accounts that one node turns down is asked of the next one, whatever the code', async () => {
  for (const [i, error] of [{ code: -32602, message: 'requires at least one filter' }, { code: -32603, message: 'index budget exhausted' }, { code: -32010, message: 'excluded from account secondary indexes' }].entries()) {
    const n = says([200, { error }], [200], [200]), rpc = createRpc([`picky${i}`, 'b'], n); assert.equal(await rpc('getProgramAccounts'), 'yes'); assert.equal(await rpc('getProgramAccounts'), 'yes'); assert.deepEqual(n.asked, [`picky${i}`, 'b', 'b'])
    // Other questions still go to it, and there a no stays a no.
    const m = says([200, { error }]); await assert.rejects(createRpc([`picky${i}`, 'b'], m)('getAccountInfo'), (e) => e instanceof RpcError && e.code === error.code); assert.deepEqual(m.asked, [`picky${i}`])
  }
})
test('public nodes are asked no faster than they take it, and another node helps out', async () => {
  const n = says([200]), rpc = createRpc('one#paced', n), t = Date.now(); await Promise.all(Array.from({ length: 6 }, () => rpc('getTransaction'))); const ms = Date.now() - t
  assert.equal(n.asked.length, 6); assert.ok(ms > 4500 && ms < 6500, String(ms)); await Promise.all(Array.from({ length: 30 }, () => rpc('getSlot'))); assert.ok(Date.now() - t < ms + 500)
  const two = says([200]), both = createRpc(['two#paced', 'free'], two), t2 = Date.now(); await Promise.all(Array.from({ length: 9 }, () => both('getTransaction'))); assert.ok(Date.now() - t2 < 500); assert.equal(two.asked.filter((u) => u === 'free').length, 6)
})
test('a node that is busy with others is asked again soon, one that we asked too often is left alone', async () => {
  const reply = (left: string) => { let n = 0; return (async () => (n++ ? new Response('{"jsonrpc":"2.0","id":1,"result":"yes"}') : new Response('{}', { status: 429, headers: { 'retry-after': '3', 'x-ratelimit-method-remaining': left, 'x-ratelimit-rps-remaining': '200', 'x-ratelimit-endpoint-remaining': '-4000' } }))) as unknown as typeof fetch }
  const took = async (url: string, left: string) => { const t = Date.now(); assert.equal(await createRpc(url, { fetch: reply(left) })('getTransaction'), 'yes'); return Date.now() - t }
  // Eight refusals in nine, as on devnet on a bad day: with a second between two tries the answer still comes within the usual patience.
  let n = 0; const bad = (async () => (++n % 9 ? new Response('{}', { status: 429, headers: { 'retry-after': '10', 'x-ratelimit-method-remaining': '147' } }) : new Response('{"jsonrpc":"2.0","id":1,"result":"yes"}'))) as unknown as typeof fetch
  const often = createRpc('worse', { fetch: bad })('getSlot')
  const [soon, late] = await Promise.all([took('busy', '4'), took('ours', '0')]); assert.ok(soon < 1500, String(soon)); assert.ok(late > 3000, String(late)); assert.equal(await often, 'yes'); assert.equal(n, 9)
})
test('somebody with an empty wallet is told so, whatever version the node has', () => {
  for (const e of ['AccountNotFound', 'InvalidAccountForFee', 'InsufficientFundsForFee', { InsufficientFundsForRent: { account_index: 0 } }]) assert.equal(failOf(e).code, 'insufficient_funds'); assert.equal(failOf('BlockhashNotFound').code, 'blockhash_expired'); assert.equal(failOf('AccountInUse').code, 'simulation_failed')
})
