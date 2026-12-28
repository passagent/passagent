// Starts everything in one process, says when it is ready, and leaves without cutting anybody off.
import { ruleText } from 'escrow-sdk/encoders'
import { type Rpc, createRpc } from 'escrow-sdk/rpc'
import { type Api, api as apiOf } from './api.ts'
import { Blobs } from './blobs.ts'
import { calm } from './calm.ts'
import { type Db, openDb } from './db.ts'
import { type Env, readEnv } from './env.ts'
import { http } from './http.ts'
import { Indexer } from './indexer.ts'
import { launch as launcher } from './launch.ts'
import { readRegistry } from './registry.ts'
import { site as siteOf } from './site.ts'
import { Streams } from './stream.ts'

export interface Options { env?: Partial<Env>; rpc?: Rpc; launchRpc?: Rpc; now?: () => number; log?: (s: string) => void; db?: Db; fetch?: typeof fetch }
/** `o` replaces the network and the clock in tests. */
export async function start(o: Options = {}) {
  const env: Env = { ...readEnv(), ...o.env }, log = o.log ?? ((s: string) => console.log(`${new Date().toISOString()} ${s}`))
  env.problems.forEach((p) => log(`settings: ${p}`))
  const db = o.db ?? await openDb(env.databaseUrl, env.dataDir), rpc = o.rpc ?? createRpc(env.rpc)
  log(`database: ${db.kind === 'postgres' ? 'Postgres' : 'inside this process'}, cluster: ${env.cluster}`)
  const files = readRegistry(env.registryDir, env.repoUrl, env.sourceCommit)
  const blobs = new Blobs(db, env.maxLooseBytes, o.now), launch = launcher({ mint: env.tokenMint, xUrl: env.xUrl, rpc: o.launchRpc ?? o.rpc ?? createRpc(env.launchRpc, { timeoutMs: 8000 }), every: env.launchEveryMs, log })
  const index = new Indexer({ db, rpc, blobs, registry: files.data, rule: ruleText, every: env.indexEveryMs, refreshEvery: env.refreshEveryMs, log, ...(o.now ? { now: o.now } : {}), pool: { listed: env.pools, defaultPool: env.defaultPool, tokenPool: env.tokenPool, tokenPoolMinRunners: env.tokenPoolMinRunners, engineId: files.engine.id } })
  const site = siteOf(env.webDir, db, files.engine); if (!site.page) log('site: there is no build, so only the API answers')
  for (const k of ['sdk', 'cli', 'mcp'] as const) { const path = site.packed(k); if (!env.packages[k] && env.siteUrl && path) env.packages[k] = env.siteUrl + path }
  let kept = false, api: Api | null = null, port = 0, was = false
  const quiet = calm({ need: env.calmMs, probe: () => fetch(`http://127.0.0.1:${port}/api/v1/launch`, { signal: AbortSignal.timeout(5000) }).then((r) => r.text()), log })
  /** What this server is still waiting for. Once it was ready it stays so: a node that is away later is no reason to take the site down. */
  const waits = () => (was ? [] : [...(kept ? [] : ['files']), ...(launch.known() ? [] : ['the launch question']), ...(index.first ? [] : ['the first look at the chain']), ...(quiet.ready() ? [] : ['a calm machine']), ...(env.hold ? ['HOLD_READY'] : [])])
  const ready = () => { if (!was && !waits().length) { was = true; log('ready') } return was }
  api = apiOf({ env, index, blobs, launch, rpc, engine: files.engine, log, ready })
  const streams = new Streams(index, launch, env.rate)
  const status = () => ({ ready: ready(), waitsFor: waits(), launch: launch.status(), index: { live: index.live, events: index.world.events.length, jobs: index.world.jobs.size, missing: index.hidden, error: index.error ? 'no answer' : null, ...index.health() }, streams: streams.open.size, database: db.kind })
  const server = http({ env, api, blobs, index, launch, site, streams, rpc, ready, status, log })

  port = await server.listen(env.port, env.host); log(`listening on ${port}`)
  // The files of both versions have to be in the database before a page of this one goes out, because the other server may be asked for them.
  const prepare = async () => { for (const b of files.blobs) await blobs.put(b, true); await site.keep(); kept = true }
  const again = async () => { for (let wait = 500; !ending; wait = Math.min(15_000, wait * 2)) try { return await prepare() } catch (e: any) { log(`files: ${e.message} (trying again)`); await new Promise((ok) => setTimeout(ok, wait)) } }
  let ending: Promise<void> | null = null
  launch.onLaunch(({ tokenMint }) => void (async () => { for (let i = 0; tokenMint && i < 60 && !ending; i++) { if (await index.adopt(tokenMint).catch(() => false)) return; await new Promise((ok) => setTimeout(ok, 5000)) } })())
  const first = Promise.all([again(), launch.start(), index.start()]).then(() => { if (!ending) quiet.start(); ready(); void api!.verifiedBuild(o.fetch) }, (e) => log(`start: ${e.message}`))
  const hourly = setInterval(() => void api!.verifiedBuild(o.fetch), 600_000); hourly.unref()

  /** Goes on answering for a moment, because the last requests are still on their way here. Then ends what is open, and only then stops. */
  const stop = (drain = env.drainMs) => (ending ??= (async () => {
    log('stopping: still answering'); clearInterval(hourly); quiet.stop(); launch.stop()
    await new Promise((ok) => setTimeout(ok, drain))
    server.leave(); await server.close(); await index.stop(); await first.catch(() => {}); if (!o.db) await db.close(); log('stopped')
  })())
  return { env, port, url: `http://127.0.0.1:${port}`, stop, index, blobs, launch, db, streams, ready, started: first }
}
if (import.meta.main) {
  const server = await start()
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void server.stop(signal === 'SIGINT' ? 0 : undefined).then(() => process.exit(0), () => process.exit(1)) })
}
