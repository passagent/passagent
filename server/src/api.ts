// What each route of DESIGN.md section 11.4 answers with: the types of INTERFACE.md, drawn from the index.
import { isAddress } from 'escrow-sdk/bytes'
import { baseUnits } from 'escrow-sdk/encoders'
import { readTokenAccount } from 'escrow-sdk/layout'
import { ARTIFACT_GRACE_SECS, CORE, MAX_DEADLINE_SECS, MAX_VERDICT_TIMEOUT_SECS, MIN_DEADLINE_SECS, MIN_VERDICT_TIMEOUT_SECS, NATIVE_MINT, REVEAL_SLOTS, TOKEN, TOKEN_2022, pda } from 'escrow-sdk/programs'
import { type Rpc, getAccounts } from 'escrow-sdk/rpc'
import type { Address, EventFilter, Health, JobQuery, Money, Page, ProtocolInfo } from 'escrow-sdk/types'
import { BadQuery, type Need, accountView, blobsOf, defaultPool, jobDetail, jobsOf, listDisputes, listEvents, listJobs, listRunners, listWorkers, money, poolInfos, registryOf, rowBlobs, runnerDetail, statsOf, subBlobs, submissionDetail, workerDetail } from 'escrow-sdk/view'
import { MAX_BLOB, type Blobs } from './blobs.ts'
import { usualCaps, type Env } from './env.ts'
import type { Indexer } from './indexer.ts'
import type { Launch } from './launch.ts'
import type { Kind } from './limits.ts'
import type { Engine } from './registry.ts'

/** An answer that is not the one asked for, in the shape of section 11.4. */
export class Refusal extends Error { status: number; code: string; wait: number; constructor(status: number, code: string, text: string, wait = 0) { super(text); this.status = status; this.code = code; this.wait = wait } }
const bad = (text: string) => new Refusal(400, 'bad_request', text), missing = (text: string) => new Refusal(404, 'not_found', text)
export const VERSION = '0.1.0'

type Q = URLSearchParams
const one = (q: Q, k: string, most = 200) => { const v = q.get(k); if (v === null || v === '') return undefined; if (v.length > most) throw bad(`${k} is too long.`); return v }
const many = (q: Q, k: string) => { const l = q.getAll(k).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean); if (l.length > 50 || l.some((x) => x.length > 100)) throw bad(`${k} is too long.`); return l.length ? l : undefined }
const address = (k: string, v: string | undefined): Address | undefined => { if (v !== undefined && !isAddress(v)) throw bad(`${k} is not a Solana address.`); return v }
const addresses = (q: Q, k: string) => { const l = many(q, k); l?.forEach((x) => address(k, x)); return l }
const paging = (q: Q) => { const n = one(q, 'limit'), cursor = one(q, 'cursor'); if (n !== undefined && !/^[1-9]\d{0,2}$/.test(n)) throw bad('limit is a number from 1 to 200.'); return { ...(cursor ? { cursor } : {}), ...(n ? { limit: Math.min(200, Number(n)) } : {}) } }
/** Leaves out what was not asked for, so that a query holds only what it says. */
const only = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> }
export const eventFilter = (q: Q): EventFilter => only({ job: address('job', one(q, 'job')), submission: address('submission', one(q, 'submission')), address: address('address', one(q, 'address')), types: many(q, 'types') })
function jobQuery(q: Q): JobQuery {
  const openTo = one(q, 'openTo'), known = one(q, 'knownOnly'); if (openTo !== 'anyone') address('openTo', openTo); if (known !== undefined && !/^(true|false|1|0)$/.test(known)) throw bad('knownOnly is true or false.')
  return { ...only({ phases: many(q, 'phases'), jobTypes: many(q, 'jobTypes'), verifiers: addresses(q, 'verifiers'), mints: addresses(q, 'mints'), poster: address('poster', one(q, 'poster')), openTo, q: one(q, 'q'), knownOnly: known === undefined ? undefined : known === 'true' || known === '1', sort: one(q, 'sort') }), ...paging(q) }
}

export interface Parts { env: Env; index: Indexer; blobs: Blobs; launch: Launch; rpc: Rpc; engine: Engine; log: (s: string) => void; ready: () => boolean }
export function api({ env, index, blobs, launch, rpc, engine, log, ready }: Parts) {
  const w = () => index.world, build = { state: 'unknown', at: 0 }, buildUrl = `https://verify.osec.io/status/${CORE}`, purse = new Map<Address, { at: number; money: Promise<Money[]> }>()

  /** The public service that compares programs with their source. Asked once an hour, and only about programs that are there. */
  async function verifiedBuild(ask: typeof fetch = fetch) {
    if (env.cluster !== 'mainnet-beta' || !index.live || Date.now() - build.at < 3_600_000) return
    build.at = Date.now()
    try { const r = await ask(buildUrl, { signal: AbortSignal.timeout(10_000) }); if (r.ok) build.state = (await r.json() as { is_verified?: boolean }).is_verified ? 'verified' : 'unverified' } catch { log('build check: the verification service does not answer') }
  }
  /** What one job may hold while the programs can still be changed. */
  const caps = (own: Address | null, of = env.maxRewards): Money[] => of.flatMap(({ token, amount }) => {
    const id = token === 'TOKEN' ? own : token, m = [...w().mints.values()].find((x) => x.id === id || (x.listed && x.symbol === token)), n = m && baseUnits(amount, m.decimals); return m && n ? [money(w(), m.id, n)] : []
  })
  const limits = (own: Address | null) => { if (!index.authorities.get(CORE) || !env.maxRewards.length) return []; const l = caps(own); return l.length ? l : caps(own, usualCaps()) }
  const protocol = (): ProtocolInfo => {
    const out = launch.view()
    return {
      cluster: env.cluster,
      core: { programId: CORE, rulesVersion: 1, upgradeAuthority: index.authorities.get(CORE) ?? null, verifiedBuild: build.state, verifiedBuildUrl: env.cluster === 'mainnet-beta' && index.live ? buildUrl : null, sourceUrl: env.repoUrl, sourceCommit: env.sourceCommit, live: index.live === true, closedAt: index.config?.closedAt ?? null },
      params: { serviceBps: index.config?.serviceBps ?? 0, revealSlots: REVEAL_SLOTS, artifactGraceSecs: ARTIFACT_GRACE_SECS, minDeadlineSecs: MIN_DEADLINE_SECS, maxDeadlineSecs: MAX_DEADLINE_SECS, minVerdictTimeoutSecs: MIN_VERDICT_TIMEOUT_SECS, maxVerdictTimeoutSecs: MAX_VERDICT_TIMEOUT_SECS, maxRewards: limits(out.tokenMint) },
      limits: { maxMetaLen: 16_384, maxCheckLen: MAX_BLOB, maxParamsLen: 262_144, maxArtifactLen: MAX_BLOB, maxOutputLen: 4096, maxFuel: '20000000000', maxTitleLen: 80, maxDescriptionLen: 4000, maxTags: 5, maxTagLen: 24, maxInputs: 8, maxInputLen: MAX_BLOB },
      engine: { id: engine.id, version: engine.version, url: `/engine/${engine.id}.wasm`, len: engine.body.length },
      defaults: { poolId: defaultPool(w()), verifyPay: env.verifyPay, commitDeposit: env.commitDeposit, fuelLimit: env.fuelLimit, deadlineSecs: env.deadlineSecs },
      slot: { current: w().clock.slot(), msPerSlot: w().clock.msPerSlot }, tokenMint: out.tokenMint, xUrl: out.xUrl, packages: env.packages,
    }
  }
  const health = (): Health => ({ ok: ready() && !index.error, version: VERSION, ...index.health() })

  /** SOL, the listed tokens and the project's own, for one address. */
  async function balances(who: Address): Promise<Money[]> {
    const mine = launch.view().tokenMint, tokens = [...new Set([...w().registry.mints.map((m) => m.id), ...(mine ? [mine] : [])])].flatMap((id) => { const m = w().mints.get(id); return m && id !== NATIVE_MINT ? [m] : [] })
    const at = await Promise.all(tokens.map((m) => pda.tokens(who, m.id, m.program === 'token-2022' ? TOKEN_2022 : TOKEN))), { accounts } = await getAccounts(rpc, [who, ...at])
    return [money(w(), NATIVE_MINT, accounts[0]?.lamports ?? 0n), ...tokens.flatMap((m, i) => { const a = accounts[i + 1], t = a && readTokenAccount(a.data); return t && t.amount > 0n ? [money(w(), m.id, t.amount)] : [] })]
  }
  /** The same answer for four seconds. When no node answers, the page is drawn without balances. */
  async function purseOf(who: Address): Promise<Money[]> {
    const now = Date.now(); let p = purse.get(who)
    if (!p || now - p.at > 4000) { purse.set(who, (p = { at: now, money: balances(who) })); if (purse.size > 5000) for (const k of purse.keys()) { if (purse.size <= 2500) break; purse.delete(k) } }
    try { return await p.money } catch { purse.delete(who); return [] }
  }

  const jobTexts = async (id: Address) => { await index.texts([id]); await blobs.load(blobsOf(w(), id)) }
  /** Draws once to see what is needed, loads it, and draws again. */
  async function subs<T>(draw: () => T, ids: (x: T) => Address[]): Promise<T> {
    const n: Need = new Map(), found = ids(draw()); await index.texts(new Set(found.flatMap((id) => w().subs.get(id)?.job ?? [])))
    for (const id of found) { subBlobs(w(), id, n); const job = w().subs.get(id)?.job; if (job) blobsOf(w(), job, n) }
    await blobs.load(n); return draw()
  }
  const known = async (id: Address, has: () => boolean) => { if (!has() && index.live) await index.seek(id).catch(() => {}) }

  /** Path, what it costs, and the answer. `:id` is an address. */
  const routes: [path: string, kind: Kind, answer: (q: Q, id: Address) => unknown][] = [
    ['/api/v1/protocol', 'read', () => protocol()],
    ['/api/v1/launch', 'read', () => launch.view()],
    ['/api/v1/registry', 'read', () => registryOf(w())],
    ['/api/v1/stats', 'read', () => statsOf(w())],
    ['/api/v1/jobs', 'read', (q) => listJobs(w(), jobQuery(q), async (ids) => { const n: Need = new Map(); await index.texts(ids); for (const id of ids) blobsOf(w(), id, n); await blobs.load(n) })],
    ['/api/v1/jobs/:id', 'read', async (_, id) => { await known(id, () => w().jobs.has(id)); await jobTexts(id); return jobDetail(w(), id) ?? (() => { throw missing('There is no job at this address.') })() }],
    ['/api/v1/submissions/:id', 'read', async (_, id) => { await known(id, () => w().subs.has(id)); const s = w().subs.get(id); if (s) await jobTexts(s.job); return submissionDetail(w(), id) ?? (() => { throw missing('There is no submission at this address.') })() }],
    ['/api/v1/disputes', 'read', (q) => { const o = { ...only({ pool: address('pool', one(q, 'pool')) }), ...paging(q) }; return subs(() => listDisputes(w(), o), (p: Page<{ submission: { id: Address } }>) => p.items.map((x) => x.submission.id)) }],
    ['/api/v1/workers', 'read', (q) => listWorkers(w(), { ...only({ sort: one(q, 'sort') }), ...paging(q) })],
    ['/api/v1/workers/:id', 'read', (_, id) => subs(() => workerDetail(w(), id) ?? (() => { throw missing('This address has not handed in any work.') })(), (d) => d.recent.map((s) => s.id))],
    ['/api/v1/pools', 'read', () => poolInfos(w())],
    ['/api/v1/runners', 'read', (q) => listRunners(w(), { ...only({ pool: address('pool', one(q, 'pool')), authority: address('authority', one(q, 'authority')) }), ...paging(q) })],
    ['/api/v1/runners/:id', 'read', async (_, id) => { await known(id, () => w().runners.has(id)); return subs(() => runnerDetail(w(), id) ?? (() => { throw missing('There is no runner at this address.') })(), (d) => d.recent.map((a) => a.submission)) }],
    ['/api/v1/accounts/:id', 'page', async (_, id) => { const n: Need = new Map(), jobs = jobsOf(w(), id), money = await purseOf(id); await index.texts(jobs); for (const j of jobs) rowBlobs(w(), j, n); for (const s of w().subs.keys()) if (jobs.includes(w().subs.get(s)!.job)) subBlobs(w(), s, n); await blobs.load(n); return accountView(w(), id, money) }],
    ['/api/v1/events', 'read', (q) => { const o = { ...eventFilter(q), ...paging(q) }; if (o.cursor && !/^\d+:\d+:\d+$/.test(o.cursor)) throw bad('This cursor does not belong to the list.'); return listEvents(w(), o) }],
  ]
  const table = routes.map(([path, kind, answer]) => ({ kind, answer, free: /\/(protocol|launch|registry)$/.test(path), at: new RegExp(`^${path.replace(':id', '([^/]+)')}/?$`) }))
  return {
    protocol, health, verifiedBuild,
    /** Finds the route of a path. Null: there is none. */
    find(path: string): { kind: Kind; answer: (q: Q) => Promise<unknown> } | null {
      for (const r of table) {
        const m = r.at.exec(path); if (!m) continue
        return { kind: r.kind, answer: async (q) => {
          if (m[1] !== undefined && !isAddress(m[1])) throw bad('This is not a Solana address.')
          if (!r.free && !index.first) throw new Refusal(503, 'not_ready', 'The index is still being built. Try again in a moment.', 5)
          try { return await r.answer(q, m[1] ?? '') } catch (e) { if (e instanceof BadQuery) throw bad(e.message); throw e }
        } }
      }
      return null
    },
  }
}
export type Api = ReturnType<typeof api>
