import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { test } from 'node:test'
import { type Rpc, RpcDown, RpcError, createRpc } from 'escrow-sdk/rpc'
import { METHODS } from '../src/proxy.ts'
import { Chain, boot, folder, listen, until, webDir, who } from './kit.ts'

const ask = (s: { call: (p: string, i?: RequestInit) => Promise<Response> }, body: unknown, headers: Record<string, string> = {}) => s.call('/api/v1/rpc', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
test('the site reaches the node through a short list of questions', async () => {
  const chain = new Chain(), s = await boot(chain); assert.equal(METHODS.size, 14)
  const r = await ask(s, { jsonrpc: '2.0', id: 5, method: 'getLatestBlockhash', params: [] }); assert.equal(r.status, 200); assert.equal(r.headers.get('access-control-allow-origin'), null); const v = await r.json() as any; assert.equal(v.id, 5); assert.equal(v.result.value.blockhash, who('blockhash'))
  assert.equal((await (await ask(s, { id: 1, method: 'getProgramAccounts', params: [who('x')] })).json() as any).error.code, -32601); assert.deepEqual((await (await ask(s, [{ id: 'a', method: 'getSlot' }, { id: 'b', method: 'requestAirdrop' }])).json() as any[]).map((x) => [x.id, !!x.error]), [['a', false], ['b', true]])
  for (const body of ['no json', '[]', 'null', JSON.stringify(Array(11).fill({ method: 'getSlot' }))]) assert.equal((await ask(s, body)).status, 400); assert.equal((await ask(s, { method: 'getSlot', pad: 'x'.repeat(70_000) })).status, 413); assert.equal((await ask(s, '{}', { 'content-type': 'text/plain' })).status, 400); assert.equal((await s.call('/api/v1/rpc')).status, 404)
  assert.equal((await (await ask(s, { id: 1, method: 'getBalance', params: 'x' })).json() as any).error.code, -32602)
  chain.down = true; const away = await ask(s, { id: 1, method: 'getSlot' }), down = await away.json() as any; assert.equal(away.status, 503); await assert.rejects(createRpc(`${s.url}/api/v1/rpc`)('getSlot'), RpcDown); assert.deepEqual(down.error, { code: -32000, message: 'No Solana node answers right now.' }); await s.stop()
  const t = await boot(new Chain(), {}, { rpc: (async (m: string) => { if (m === 'sendTransaction') throw new RpcError(-32002, 'simulation failed', { logs: ['a'] }); return 1 }) as Rpc }); assert.deepEqual((await (await ask(t, { id: 1, method: 'sendTransaction', params: ['x'] })).json() as any).error, { code: -32002, message: 'simulation failed', data: { logs: ['a'] } }); await t.stop()
  const u = await boot(new Chain(), { rate: 0.1 }), codes = new Set<number>(); for (let i = 0; i < 45; i++) codes.add((await ask(u, { id: 1, method: 'getSlot' })).status); assert.deepEqual([...codes], [200, 429]); await u.stop()
})
test('SIGTERM: it goes on answering, finishes what is open, ends the streams and leaves', { timeout: 60_000 }, async (t) => {
  const chain = await new Chain().setUp(); chain.deployed = false
  const node = createServer(async (req, res) => { let b = ''; for await (const x of req) b += x; const q = JSON.parse(b); res.setHeader('content-type', 'application/json'); try { res.end(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: await chain.rpc(q.method, q.params) })) } catch (e: any) { res.end(JSON.stringify({ jsonrpc: '2.0', id: q.id, error: { code: e.code ?? 1, message: e.message } })) } }); await new Promise<void>((ok) => node.listen(0, '127.0.0.1', ok))
  const rpc = `http://127.0.0.1:${(node.address() as any).port}`, main = new URL('../src/main.ts', import.meta.url).pathname, out: string[] = []
  const child = spawn(process.execPath, [main], { env: { PATH: process.env.PATH, PORT: '0', HOST: '127.0.0.1', CLUSTER: 'localnet', SOLANA_RPC_URL: rpc, LAUNCH_RPC_URL: rpc, TOKEN_MINT: who('hidden'), X_URL: 'https://x.com/hidden_name', DATA_DIR: `${folder()}/db`, WEB_DIR: webDir(), DRAIN_SECONDS: '1' } }), code = new Promise<number | null>((ok) => child.on('exit', ok)); t.after(() => { child.kill('SIGKILL'); node.closeAllConnections(); node.close() }); for (const o of [child.stdout, child.stderr]) o.on('data', (d) => out.push(String(d)))
  await until(() => /listening on (\d+)/.test(out.join('')), 20_000); const port = Number(/listening on (\d+)/.exec(out.join(''))![1]), url = `http://127.0.0.1:${port}`; await until(async () => (await fetch(`${url}/api/health`)).status === 200, 20_000)
  const ear = await listen(`${url}/api/v1/stream`), slow = connect(port, '127.0.0.1'); let said = ''; slow.on('data', (d) => { said += d }); slow.write('PUT /api/v1/blobs HTTP/1.1\r\nhost: x\r\ncontent-length: 10\r\n\r\nhello'); await new Promise((r) => setTimeout(r, 100))
  const at = Date.now(); child.kill('SIGTERM'); await until(() => out.join('').includes('stopping')); await new Promise((r) => setTimeout(r, 300)); assert.equal((await fetch(`${url}/api/health`)).status, 200, 'still answering'); assert.equal(ear.state.ended, false)
  await until(() => ear.state.ended); await new Promise((r) => setTimeout(r, 200)); assert.equal(child.exitCode, null, 'the upload is still open'); slow.write('world'); await until(() => said.includes('"len":10')); assert.match(said, /connection: close/i)
  assert.equal(await code, 0); assert.ok(Date.now() - at < 6000); assert.match(out.join(''), /stopped/); assert.equal(out.join('').includes(who('hidden')) || out.join('').includes('hidden_name'), false); await assert.rejects(fetch(url));
})
