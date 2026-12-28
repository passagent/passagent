/** A server on the chain in memory (packages/sdk/test/view-kit.ts), with its own database and a small site and registry on disk. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { hashOf } from 'escrow-sdk/bytes'
import type { ChainEvent } from 'escrow-sdk/types'
import { Chain, who } from '../../packages/sdk/test/view-kit.ts'
import { type Db, openDb } from '../src/db.ts'
import { type Env, readEnv } from '../src/env.ts'
import { type Options, start } from '../src/main.ts'
import { readRegistry } from '../src/registry.ts'

export { Chain, who, type Db }
let count = 0
/** A new database for a test: inside the process, or, with TEST_DATABASE_URL, a new one on that Postgres server. */
export async function memory(): Promise<Db> {
  const at = process.env.TEST_DATABASE_URL; if (!at) return openDb('', 'memory')
  const name = `t_${process.pid}_${count++}`, admin = await openDb(at, ''); await admin.query(`create database ${name}`); await admin.close(); return openDb(Object.assign(new URL(at), { pathname: `/${name}` }).href, '')
}
export const registryDir = new URL('../../registry', import.meta.url).pathname
const registry = readRegistry(registryDir)
export const SUMS = registry.data.templates.find((t) => t.id === 'table.sums')!, CHECK = SUMS.checkHash, ENGINE = registry.engine.id, LISTED = registry.data
const put = (dir: string, files: Record<string, string | Buffer>) => { for (const [n, b] of Object.entries(files)) { mkdirSync(join(dir, n, '..'), { recursive: true }); writeFileSync(join(dir, n), b) } return dir }
export const folder = () => mkdtempSync(join(tmpdir(), 'escrow-'))
export const webDir = (mark = 'aaaaaaaa') => put(folder(), { 'index.html': `<!doctype html><html><head><script>window.a=1</script><script type="module" src="/assets/index-${mark}.js"></script></head><body>${'page '.repeat(300)}</body></html>`, [`assets/index-${mark}.js`]: `/* ${mark} */ ${'let x = 1;'.repeat(200)}`, 'brand/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' })

export const until = async (f: () => unknown, ms = 8000) => { for (const t = Date.now(); ; ) { if (await f()) return; if (Date.now() - t > ms) throw new Error(`waited in vain for ${f}`); await new Promise((r) => setTimeout(r, 10)) } }
/** A test that fails half way leaves its servers behind. */
const left: (() => Promise<void>)[] = []
after(() => Promise.all(left.map((stop) => stop())))
/** Every server a test starts is on a free port of this machine and looks at the chain every 60 ms. */
export async function boot(chain: Chain, env: Partial<Env> = {}, o: Partial<Options> = {}) {
  await chain.setUp(); const logs: string[] = [], db = o.db ?? await memory()
  const s = await start({ rpc: chain.rpc, now: () => chain.now, log: (x) => logs.push(x), db, fetch: (async () => Response.json({ is_verified: true })) as typeof fetch, ...o, env: { ...readEnv({}), port: 0, host: '127.0.0.1', indexEveryMs: 60, refreshEveryMs: 100_000, launchEveryMs: 60, drainMs: 0,  webDir: webDir(), rate: 100, ...env } })
  const call = (path: string, init: RequestInit = {}) => fetch(s.url + path, init)
  let over: Promise<void> | null = null; const stop = (drain?: number) => (over ??= (async () => { await s.stop(drain); if (!o.db) await db.close() })()); left.push(stop)
  return {
    ...s, logs, call, stop, get: async (path: string) => { const r = await call(path); return r.json() as any },
    put: async (body: string | Uint8Array) => (await (await call('/api/v1/blobs', { method: 'PUT', body: typeof body === 'string' ? body : Buffer.from(body) })).json() as { hash: string }).hash,
    /** Waits until everything that happened on the chain has been read. */
    synced: () => until(() => { const e = chain.txs.at(-1); return s.index.first && !s.index.unsaid.length && !s.index.dirty.size && chain.txs.every((t) => t.failed || s.index.done.has(t.signature)) && (!e || s.index.world.slot >= e.slot) }),
  }
}
/** Listens to the event stream. */
export async function listen(url: string, headers: Record<string, string> = {}) {
  const stop = new AbortController(), res = await fetch(url, { headers, signal: stop.signal }), heard: { event: string; id: string; data: any }[] = [], state = { ended: false }
  void (async () => { let rest = ''; try { for await (const part of res.body!.pipeThrough(new TextDecoderStream())) { rest += part; for (let i; (i = rest.indexOf('\n\n')) >= 0; rest = rest.slice(i + 2)) { const f = Object.fromEntries(rest.slice(0, i).split('\n').filter((l) => !l.startsWith(':')).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()])); if (f.data) heard.push({ event: f.event ?? 'message', id: f.id ?? '', data: JSON.parse(f.data) }) } } } catch { /* stopped */ } state.ended = true })()
  return { res, heard, state, types: () => heard.map((h) => (h.event === 'message' ? (h.data as ChainEvent).type : h.event)), stop: () => stop.abort() }
}
/** A day in the life of the service: jobs that are paid, returned, in dispute, waiting. */
export async function day(chain: Chain, put: (body: string) => Promise<string>) {
  const pool = await chain.createPool({ engineId: ENGINE }), run = [] as string[]; for (const n of [1, 2, 3]) run.push(await chain.bond(pool, who(`runner ${n}`), 2_000_000_000n))
  const input = await put('hosting 640\ndomains 200\naudit 1000\n'), metaHash = await put(JSON.stringify({ v: 1, title: 'Rebuild the cost table', description: 'One row per line.', tags: ['csv'], jobType: { id: 'ledger.reconcile', version: 1 }, template: { id: 'table.sums', version: 1 }, inputs: [{ name: 'costs.txt', hash: input, len: 35, mime: 'text/plain' }] })), paramsHash = await put('{"total":"1840"}'), work = await put('640\n200\n1000')
  await put('Rows add up to 1,840'); const base = { pool, checkHash: CHECK, paramsHash, metaHash }
  const paid = await chain.createJob(base), a = await chain.commit(paid, who('ann'), '640\n200\n1000'), b = await chain.commit(paid, who('ben')); chain.pass(2); chain.reveal(a); await chain.propose(a, run[0]!, { status: 1, output: 'Rows add up to 1,840' }); chain.pass(601); await chain.judge(a)
  const back = await chain.createJob({ ...base, nonce: 500n, deadline: 600 }), gone = await chain.commit(back, who('ben')); chain.pass(700); chain.skip(gone); chain.refund(back)
  const fight = await chain.createJob({ ...base, nonce: 501n, reward: 5_000_000_000n }), c = await chain.commit(fight, who('ann')); chain.pass(1); chain.reveal(c); const att = await chain.propose(c, run[0]!, { status: 2 }); chain.challenge(att, run[1]!, { status: 1 }); await chain.vote(att, run[2]!, 2)
  const state = await chain.createJob({ nonce: 502n, state: { target: who('target'), owner: null, mode: 1, offset: 0, len: 8, op: 2, value: '0a00000000000000' } }), open = await chain.createJob({ ...base, nonce: 503n, metaHash: hashOf('nowhere'), onlyWorker: who('ann') })
  return { pool, run, paid, a, b, back, gone, fight, c, att, state, open, input, metaHash, paramsHash, work }
}
