import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EMPTY_HASH, hashOf, unpack } from 'escrow-sdk/bytes'
import { CHECK, Chain, ENGINE, SUMS, boot, day, until, who } from './kit.ts'

const put = (s: Awaited<ReturnType<typeof boot>>, body: Uint8Array | string) => s.call('/api/v1/blobs', { method: 'PUT', body: typeof body === 'string' ? body : Buffer.from(body) })
test('a file goes in and comes out under its hash, with the four headers', async () => {
  const s = await boot(new Chain()), bytes = Uint8Array.from({ length: 3000 }, (_, i) => i * 7), hash = hashOf(bytes)
  for (let i = 0; i < 2; i++) { const r = await put(s, bytes); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { hash, len: 3000 }) }
  const r = await s.call(`/api/v1/blobs/${hash}`); assert.equal(r.status, 200); assert.deepEqual(new Uint8Array(await r.arrayBuffer()), bytes)
  for (const x of [r, await s.call(`/api/v1/blobs/${hash}`, { method: 'HEAD' })]) assert.deepEqual(['content-type', 'content-disposition', 'x-content-type-options', 'cache-control', 'content-length'].map((h) => x.headers.get(h)), ['application/octet-stream', 'attachment', 'nosniff', 'public, max-age=31536000, immutable', '3000'])
  assert.equal((await s.call(`/api/v1/blobs/${hashOf('no')}`, { method: 'HEAD' })).status, 404); assert.equal((await s.call(`/api/v1/blobs/${hash.toUpperCase()}`)).status, 404)
  assert.deepEqual(await (await put(s, '')).json(), { hash: EMPTY_HASH, len: 0 }); assert.equal((await s.call(`/api/v1/blobs/${EMPTY_HASH}`)).status, 200)
  // The checks of the registry are there from the start.
  assert.equal((await (await s.call(`/api/v1/blobs/${CHECK}`)).arrayBuffer()).byteLength, SUMS.checkLen); const e = await s.call(`/engine/${ENGINE}.wasm`); assert.equal(e.headers.get('content-type'), 'application/wasm'); assert.match(e.headers.get('cache-control')!, /immutable/); assert.equal(hashOf(new Uint8Array(await e.arrayBuffer())), ENGINE); await s.stop()
})
test('a file and the engine come packed into JSON for a browser that holds back downloads', async () => {
  const s = await boot(new Chain()), bytes = Uint8Array.from({ length: 1_048_576 }, (_, i) => i * 31), hash = hashOf(bytes); assert.equal((await put(s, bytes)).status, 200)
  for (const [path, is, len] of [[`/api/v1/blobs/${hash}?as=json`, hash, bytes.length], [`/api/v1/blobs/${CHECK}?as=json`, CHECK, SUMS.checkLen], [`/engine/${ENGINE}.json`, ENGINE, null]] as const) {
    const r = await s.call(path), body = new Uint8Array(await r.arrayBuffer()), said = JSON.parse(new TextDecoder().decode(body)); assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type')!, /^application\/json/); assert.equal(r.headers.get('content-disposition'), null); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable')
    assert.equal(said.hash, is); assert.equal(hashOf(unpack(body)!), is); if (len) assert.equal(said.len, len)
  }
  assert.equal((await s.call(`/api/v1/blobs/${hashOf('no')}?as=json`)).status, 404); await s.stop()
})
test('one byte over a mebibyte is too much, also when the length is not said', async () => {
  const s = await boot(new Chain()); await until(() => s.ready()); assert.equal((await put(s, new Uint8Array(1_048_576))).status, 200)
  const r = await put(s, new Uint8Array(1_048_577)); assert.equal(r.status, 413); assert.equal((await r.json() as any).error.code, 'too_large')
  const parts = new ReadableStream({ start(c) { for (let i = 0; i < 17; i++) c.enqueue(new Uint8Array(65_536)); c.close() } }); const long = await s.call('/api/v1/blobs', { method: 'PUT', body: parts, duplex: 'half' } as RequestInit).then((x) => x.status, () => 413); assert.equal(long, 413); assert.equal((await s.call('/api/health')).status, 200); await s.stop()
})
test('what nobody refers to is gone after 30 minutes, and the rest stays until 90 days after its job', async () => {
  const chain = new Chain(), s = await boot(chain), d = await day(chain, s.put), loose = await s.put('nobody wants this'), has = async (h: string) => (await s.call(`/api/v1/blobs/${h}`, { method: 'HEAD' })).status === 200; await s.synced()
  chain.pass(1700); await s.synced(); assert.equal(await s.index.sweep(), 0); const again = await s.put('asked for again'); chain.pass(200); await s.put('asked for again'); assert.equal(await s.index.sweep(), 1); assert.equal(await has(loose), false); assert.equal(await has(again), true)
  for (const h of [d.input, d.metaHash, d.paramsHash, d.work, hashOf('Rows add up to 1,840'), CHECK]) assert.ok(await has(h), 'a file of a job stays')
  // An index that does not know better deletes nothing.
  chain.pass(3000); chain.down = true; await new Promise((r) => setTimeout(r, 150)); assert.equal(await s.index.sweep(), 0); chain.down = false; await new Promise((r) => setTimeout(r, 150))
  chain.pass(89 * 86_400); assert.ok(await has(d.input)); chain.resolve(d.att); await chain.judge(d.c); chain.refund(d.open); await s.synced(); chain.pass(2 * 86_400); await s.index.sweep(); assert.ok(await has(d.input), 'the last job ended two days ago')
  chain.pass(91 * 86_400); await s.index.sweep(); assert.equal(await has(d.input), false); assert.equal(await has(d.metaHash), false); assert.ok(await has(CHECK), 'the registry keeps its own'); await s.stop()
})
test('one address cannot fill the store, and neither can many', async () => {
  const s = await boot(new Chain(), { rate: 0.1, proxyHeader: 'x-real-ip' }), send = (ip: string) => s.call('/api/v1/blobs', { method: 'PUT', body: `from ${ip} ${Math.random()}`, headers: { 'x-real-ip': ip } }), codes: number[] = []
  for (let i = 0; i < 12; i++) codes.push((await send('10.0.0.1')).status); assert.deepEqual([...new Set(codes)], [200, 429]); assert.equal(codes.indexOf(429), 9); const r = await send('10.0.0.1'); assert.ok(Number(r.headers.get('retry-after')) >= 1); assert.equal((await send('10.0.0.2')).status, 200)
  // A visitor with IPv6 owns more addresses than anybody can count, so all of a network count as one.
  codes.length = 0; for (let i = 0; i < 12; i++) codes.push((await send(`2001:db8:1:2::${i}`)).status); assert.ok(codes.includes(429)); assert.equal((await send('2001:db8:1:3::1')).status, 200); await s.stop()
  const t = await boot(new Chain(), { maxLooseBytes: 1000 }); assert.equal((await put(t, new Uint8Array(900))).status, 200); assert.equal((await put(t, new Uint8Array(200))).status, 429); await t.stop()
})
test('files of the site: pages find their way, hashed files stay for a year and for both versions', async () => {
  const s = await boot(new Chain(), { siteUrl: 'https://example.org', connect: ['https://rpc.example.org'] }); await until(() => s.ready())
  for (const p of ['/', '/jobs', `/jobs/${who('x')}`, '/docs', '/documentation']) { const r = await s.call(p); assert.equal(r.status, 200); assert.match(r.headers.get('content-type')!, /html/); assert.equal(r.headers.get('cache-control'), 'no-cache') }
  const r = await s.call('/', { headers: { 'accept-encoding': 'br' } }), csp = r.headers.get('content-security-policy')!; assert.equal(r.headers.get('content-encoding'), 'br'); assert.match(csp, /script-src 'self' 'wasm-unsafe-eval' 'sha256-[\w+/=]{44}'(;)/); assert.match(csp, /connect-src 'self' https:\/\/rpc\.example\.org;/); assert.match(csp, /worker-src 'self' blob:/); assert.equal((await s.call('/', { headers: { 'if-none-match': r.headers.get('etag')! } })).status, 304)
  const a = await s.call('/assets/index-aaaaaaaa.js'); assert.match(a.headers.get('cache-control')!, /immutable/); assert.equal((await s.call('/assets/index-bbbbbbbb.js')).status, 404); assert.equal((await s.call('/robots.txt')).status, 404); assert.equal((await s.call('/%2e%2e/%2e%2e/package.json')).status, 404); assert.equal((await s.call('/%zz')).status, 200)
  await s.db.query('insert into assets (path, type, body, at) values ($1, $2, $3, $4)', ['/assets/index-bbbbbbbb.js', 'text/javascript', Buffer.from('new'), 1]); assert.equal(await (await s.call('/assets/index-bbbbbbbb.js')).text(), 'new'); assert.deepEqual((await s.db.query('select path from assets order by path')).map((x) => x.path), ['/assets/index-aaaaaaaa.js', '/assets/index-bbbbbbbb.js', `/engine/${ENGINE}.json`, `/engine/${ENGINE}.wasm`]); await s.stop()
})
