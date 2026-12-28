import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TOKEN, TOKEN_2022 } from 'escrow-sdk/programs'
import { write } from '../../packages/sdk/test/view-kit.ts'
import { xLink } from '../src/launch.ts'
import { Chain, boot, listen, until, who } from './kit.ts'
import { misfit } from './shape.ts'

const MINT = who('the token'), X = 'https://x.com/some_name', settings = { tokenMint: MINT, xUrl: X }
test('the X address is public from the start, and the mint is not said before it is on chain', async () => {
  const chain = new Chain(), main = await new Chain().setUp(), s = await boot(chain, settings, { launchRpc: main.rpc }), ear = await listen(`${s.url}/api/v1/stream?types=job.created`); await until(() => s.ready()); await until(() => main.calls.length > 3)
  const paths = ['/', '/api/health', '/api/status', '/api/v1/protocol', '/api/v1/launch', '/api/v1/registry', '/api/v1/stats', '/api/v1/jobs', '/api/v1/events', `/api/v1/accounts/${who('ann')}`], said = async () => { let all = ''; for (const p of paths) { const r = await s.call(p); all += JSON.stringify([...r.headers]) + await r.text() } return all }
  const before = await said() + s.logs.join('\n') + JSON.stringify(ear.heard); assert.equal(before.includes(MINT), false); assert.equal((await s.get('/api/v1/protocol')).xUrl, X); assert.equal((await s.get('/api/v1/protocol')).tokenMint, null)
  assert.deepEqual(await s.get('/api/v1/launch'), { launched: false, tokenMint: null, xUrl: X }); assert.deepEqual([(await s.get('/api/status')).launch.mintSet, (await s.get('/api/status')).launch.xUsable], [true, true])
  // An account at that address that is not a mint is not a launch.
  main.others.set(MINT, { owner: who('x'), lamports: 1n, data: new Uint8Array(82) }); await new Promise((r) => setTimeout(r, 150)); assert.equal((await s.get('/api/v1/launch')).launched, false)
  const data = write.mint(6, false); main.others.set(MINT, { owner: TOKEN_2022, lamports: 1n, data }); chain.others.set(MINT, { owner: TOKEN_2022, lamports: 1n, data })
  await until(() => ear.types().includes('launch')); assert.deepEqual(ear.heard.at(-1)!.data, { tokenMint: MINT, xUrl: X }); assert.deepEqual(await s.get('/api/v1/launch'), { launched: true, tokenMint: MINT, xUrl: X }); const p = await s.get('/api/v1/protocol'); assert.deepEqual([p.tokenMint, p.xUrl], [MINT, X]); assert.deepEqual(misfit('ProtocolInfo', p), [])
  // Whoever connects later hears it at once, the token is on the list, and nobody is asked any more.
  const late = await listen(`${s.url}/api/v1/stream`); await until(() => late.types().includes('launch')); await until(async () => (await s.get('/api/v1/registry')).mints.some((m: any) => m.id === MINT && m.listed)); const n = main.calls.length; await new Promise((r) => setTimeout(r, 200)); assert.equal(main.calls.length, n)
  assert.equal(s.logs.join('\n').includes(MINT), false); ear.stop(); late.stop(); await s.stop()
})
test('a server that starts after the launch knows it before it is ready, and one that cannot ask is not ready', async () => {
  const main = await new Chain().setUp(); main.others.set(MINT, { owner: TOKEN, lamports: 1n, data: write.mint(6, false) }); main.down = true
  const s = await boot(new Chain(), settings, { launchRpc: main.rpc }); await until(() => s.index.first); await new Promise((r) => setTimeout(r, 200)); assert.equal((await s.call('/api/health')).status, 503); assert.deepEqual((await s.get('/api/status')).waitsFor, ['the launch question']); assert.equal(s.logs.filter((l) => l.startsWith('launch:') && l.includes('does not answer')).length, 1); assert.equal(s.logs.join().includes(MINT), false)
  main.down = false; await until(() => s.ready()); assert.equal((await s.get('/api/v1/protocol')).tokenMint, MINT); await s.stop()
})
test('stand-ins are never shown', async () => {
  for (const x of ['', 'https://x.com/a_name_that_is_too_long', 'https://example.org/name', 'x.com/name', 'https://x.com/name/status/1', 'javascript:alert(1)']) assert.equal(xLink(x), null); assert.equal(xLink('https://twitter.com/Name/'), 'https://x.com/Name')
  const main = await new Chain().setUp(); main.others.set(MINT, { owner: TOKEN, lamports: 1n, data: write.mint(6, false) }); const s = await boot(new Chain(), { tokenMint: MINT, xUrl: 'https://x.com/a_name_that_is_too_long' }, { launchRpc: main.rpc }); await until(() => s.ready()); assert.deepEqual(await s.get('/api/v1/launch'), { launched: true, tokenMint: MINT, xUrl: null }); await s.stop()
  const none = await boot(new Chain(), { tokenMint: 'TBA', xUrl: X }, { launchRpc: main.rpc }); await until(() => none.ready()); assert.deepEqual(await none.get('/api/v1/launch'), { launched: false, tokenMint: null, xUrl: X }); assert.equal((await none.get('/api/status')).launch.mintSet, false); await none.stop()
})
