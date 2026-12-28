/**
 * Everything a person or an agent can do, behind the members of `Adapter` in INTERFACE.md. Reads come from the server, or from a node alone when there is no server.
 * Whatever is signed is built from what the chain says at that moment. The key never leaves the `Signer`.
 */
import { Api, type Launch } from './api.ts'
import { EMPTY_HASH, base64, hashOf, hex, unbase64, unhex, utf8, concat, Reader } from './bytes.ts'
import { Chain, partiesOf, type JobNow } from './chain.ts'
import { buildDraft, encodeParams, type Built, type Measure } from './draft.ts'
import { observe } from './due.ts'
import { loadEngine, reasonId, runCheck as runHere, type RunInput, type RunOptions, type RunResult } from './engine.ts'
import { units } from './encoders.ts'
import { Fail, asFail, programFail } from './fail.ts'
import { commitment, digestOf, inputHash, seedOf, type Claimed } from './hash.ts'
import * as ix from './ix.ts'
import { ATT, SIDE, readAttestation, readReplayCheck, readStateCheck, readSubmission, readVote, type VoteAccount } from './layout.ts'
import { NATIVE_MINT, REPLAY_VERIFIER, REVEAL_SLOTS, SIZE, SLOT_HASHES, STATE_VERIFIER, TIMEOUT_MARGIN_SECS, pda } from './programs.ts'
import { createRpc, getAccount, getAccounts, type Rpc } from './rpc.ts'
import { Sender, pause, type Signer, type Tell } from './send.ts'
import type * as T from './types.ts'
import type { Address, Hex32, Instruction, Money, Signature } from './types.ts'
import { matches, mintInfo } from './view.ts'

/** How long a reveal can take at most, at the slot time of today. */
const WINDOW_MS = REVEAL_SLOTS * 220
/** What has to be kept between a commit and its reveal. Without the salt the deposit is lost. */
export interface Pending extends T.PendingReveal { owner: Address; /** base64 */ artifact: string; /** hex */ salt: string; actions: { programId: Address; accounts: Instruction['accounts']; data: string }[]; /** The reveal as it was signed together with the commit. */ signed: { tx: string; blockhash: string; lastValidBlockHeight: string } | null }
export interface PendingStore { list(): Promise<Pending[]>; put(p: Pending): Promise<void>; remove(id: string): Promise<void> }
export function memoryStore(): PendingStore { const m = new Map<string, Pending>(); return { list: async () => [...m.values()], put: async (p) => { m.set(p.id, p) }, remove: async (id) => { m.delete(id) } } }

/** Runs a check in the engine with this hash. The site hands it to a worker. */
export type Run = (engine: { id: Hex32; url: string }, input: RunInput, opts: RunOptions) => Promise<RunResult>
export interface ClientOptions {
  /** Address of the server, ending in /api. Left out: reads come from the node alone. */
  apiBase?: string | undefined
  /** One or more Solana nodes. Left out: the server passes questions on. */
  rpcUrl?: string | string[] | undefined
  fetch?: typeof fetch | undefined
  /** How long a question waits, in all, for nodes that say they are asked too often. Default 12 seconds; something that runs all day can take more. */
  patienceMs?: number | undefined
  /** Other places that serve files by hash. */
  blobMirrors?: string[] | undefined
  store?: PendingStore | undefined
  run?: Run | undefined
  /** Reads without a server. Set by `createClient`. */
  offline?: Reads | undefined
  /** Milliseconds between two questions whether a transaction is in. */
  pollMs?: number | undefined
}
export type Reads = Pick<T.Adapter<Signer>, 'getHealth' | 'getProtocol' | 'getRegistry' | 'getStats' | 'listJobs' | 'getJob' | 'getSubmission' | 'listWorkers' | 'getWorker' | 'listPools' | 'listRunners' | 'getRunner' | 'listDisputes' | 'getAccount' | 'listEvents'>
export interface SubmitOptions extends T.ActionOptions { /** Sends the caller's own verdict along with the reveal. Needs a runner of the caller in the job's pool. */ propose?: boolean }

interface Ctx { signer: Signer; signatures: Signature[]; signal: AbortSignal | undefined; tell: Tell; step(id: string): void; done(): void; sent(s: Signature): void }
const sum = (l: T.CostLine[]): Money[] => { const m = new Map<Address, Money>(); for (const { amount: a } of l) { const x = m.get(a.mint.id); m.set(a.mint.id, { mint: a.mint, amount: (BigInt(x?.amount ?? 0) + BigInt(a.amount)).toString() }) } return [...m.values()] }
const claimed = (v: T.Verdict): Claimed => ({ status: v.status === 'pass' ? 1 : 2, reason: v.reason, score: BigInt(v.score), units: BigInt(v.units), outputHash: v.outputHash })
const isUsed = (e: unknown) => e instanceof Fail && /already in use|custom 0|Custom 0/i.test(`${e.message} ${String((e.cause as Error)?.message ?? '')}`)

export class Client implements T.Adapter<Signer> {
  sample = false
  api: Api | null; rpc: Rpc; sender: Sender; chain: Chain; store: PendingStore; run: Run; reads: Reads | null
  private kept = new Map<string, { at: number; v: Promise<unknown> }>(); private ears = new Set<{ f: T.EventFilter; on: (e: T.ChainEvent) => void }>(); private off: (() => void) | null = null; private launched = new Set<(l: Launch) => void>()
  constructor(o: ClientOptions) {
    this.api = o.apiBase ? new Api(o.apiBase, o.fetch, o.blobMirrors) : null
    if (!this.api && !o.rpcUrl) throw new Error('give apiBase, rpcUrl or both')
    this.rpc = createRpc(o.rpcUrl ?? `${o.apiBase!.replace(/\/+$/, '')}/v1/rpc`, { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.patienceMs ? { patienceMs: o.patienceMs } : {}) }); this.sender = new Sender(this.rpc, o.pollMs); this.chain = new Chain(this.rpc); this.store = o.store ?? memoryStore(); this.reads = o.offline ?? null
    this.run = o.run ?? (async (e, input, opts) => runHere(await loadEngine(e.url, e.id), input, opts))
  }

  /* ---- reads ---- */
  /** The same answer for a moment, for the many small questions of one flow. */
  private soon<V>(key: string, ms: number, get: () => Promise<V>): Promise<V> { const k = this.kept.get(key); if (k && Date.now() - k.at < ms) return k.v as Promise<V>; const v = get(); this.kept.set(key, { at: Date.now(), v }); v.catch(() => { if (this.kept.get(key)?.v === v) this.kept.delete(key) }); return v }
  private async ask<V>(path: string, q: Record<string, unknown> | undefined, other: (r: Reads) => Promise<V>): Promise<V> {
    if (!this.api) { if (!this.reads) throw new Fail('api_unavailable'); return other(this.reads) }
    try { return await this.api.must<V>(path, q) } catch (e) { if (this.reads && e instanceof Fail && e.code === 'api_unavailable') return other(this.reads); throw e }
  }
  private async find<V>(path: string, other: (r: Reads) => Promise<V | null>): Promise<V | null> {
    if (!this.api) { if (!this.reads) throw new Fail('api_unavailable'); return other(this.reads) }
    try { return await this.api.get<V>(path) } catch (e) { if (this.reads && e instanceof Fail && e.code === 'api_unavailable') return other(this.reads); throw e }
  }
  getHealth = () => this.ask<T.Health>('/health', undefined, (r) => r.getHealth())
  getProtocol = async () => { const p = await this.ask<T.ProtocolInfo>('/v1/protocol', undefined, (r) => r.getProtocol()); this.kept.set('protocol', { at: Date.now(), v: Promise.resolve(p) }); this.chain.msPerSlot = p.slot.msPerSlot; return p }
  getRegistry = () => this.ask<T.Registry>('/v1/registry', undefined, (r) => r.getRegistry())
  getStats = () => this.ask<T.Stats>('/v1/stats', undefined, (r) => r.getStats())
  listJobs = (q: T.JobQuery = {}) => this.ask<T.JobPage>('/v1/jobs', { ...q }, (r) => r.listJobs(q))
  getJob = (id: Address) => this.find<T.JobDetail>(`/v1/jobs/${id}`, (r) => r.getJob(id))
  getSubmission = (id: Address) => this.find<T.SubmissionDetail>(`/v1/submissions/${id}`, (r) => r.getSubmission(id))
  listWorkers = (q: T.WorkerQuery = {}) => this.ask<T.Page<T.Worker>>('/v1/workers', { ...q }, (r) => r.listWorkers(q))
  getWorker = (a: Address) => this.find<T.WorkerDetail>(`/v1/workers/${a}`, (r) => r.getWorker(a))
  listPools = () => this.ask<T.PoolInfo[]>('/v1/pools', undefined, (r) => r.listPools())
  listRunners = (q: T.RunnerQuery = {}) => this.ask<T.Page<T.Runner>>('/v1/runners', { ...q }, (r) => r.listRunners(q))
  getRunner = (id: Address) => this.find<T.RunnerDetail>(`/v1/runners/${id}`, (r) => r.getRunner(id))
  listDisputes = (q: { pool?: Address; cursor?: string; limit?: number } = {}) => this.ask<T.Page<T.SubmissionDetail>>('/v1/disputes', { ...q }, (r) => r.listDisputes(q))
  listEvents = (q: T.EventQuery = {}) => this.ask<T.Page<T.ChainEvent>>('/v1/events', { ...q }, (r) => r.listEvents(q))
  protocol = () => this.soon('protocol', 15_000, this.getProtocol)
  registry = () => this.soon('registry', 60_000, this.getRegistry)
  /** The server's view with the reveals that are kept here. */
  getAccount = async (address: Address): Promise<T.AccountView> => {
    const v = await this.ask<T.AccountView>(`/v1/accounts/${address}`, undefined, (r) => r.getAccount(address)), mine = (await this.store.list()).filter((p) => p.owner === address)
    if (!mine.length) return v
    const slot = await this.sender.slot().catch(() => 0), states = await getAccounts(this.rpc, mine.map((p) => p.submission)).then((x) => x.accounts, () => null), open: Pending[] = []
    for (const [i, p] of mine.entries()) {
      const a = states?.[i], s = a && a.data.length === SIZE.submission ? readSubmission(a.data) : null
      // shown already, or never committed, or somebody else's by now
      if (states && ((s && (s.state !== 0 || s.commitment !== this.commitmentOf(p))) || (!s && p.commitSlot && slot > p.revealBySlot) || (!s && !p.commitSlot && slot > p.revealBySlot))) { await this.store.remove(p.id); continue }
      if (s) open.push({ ...p, commitSlot: Number(s.commitSlot), revealBySlot: Number(s.commitSlot) + REVEAL_SLOTS })
    }
    const reveal: T.Claimable[] = open.filter((p) => slot <= p.revealBySlot).map((p) => ({ kind: 'reveal', action: 'resumeReveal', target: p.submission, amount: null, text: 'Work that is locked in and still has to be shown' }))
    return { ...v, pendingReveals: open.map(({ id, job, submission, seq, artifactHash, artifactLen, commitSlot, revealBySlot }) => ({ id, job, submission, seq, artifactHash, artifactLen, commitSlot, revealBySlot })), claimables: [...reveal, ...v.claimables] }
  }
  private commitmentOf = (p: Pending) => commitment({ job: p.job, worker: p.owner, artifactHash: p.artifactHash, artifactLen: p.artifactLen, salt: unhex(p.salt) })

  /** One stream for everybody on the page; what matches is sorted out here. */
  subscribe = (f: T.EventFilter, on: (e: T.ChainEvent) => void): (() => void) => {
    const ear = { f, on }; this.ears.add(ear); this.listen()
    return () => { this.ears.delete(ear); setTimeout(() => { if (!this.ears.size && !this.launched.size && this.off) { this.off(); this.off = null } }, 3000) }
  }
  /** Calls back when the project's own token is out. */
  onLaunch(f: (l: Launch) => void): () => void { this.launched.add(f); this.listen(); return () => { this.launched.delete(f) } }
  private listen() {
    if (this.off || !this.api) return
    const news = (type: string): T.ChainEvent => ({ id: '', slot: 0, at: Math.floor(Date.now() / 1000), signature: '', type, job: null, submission: null, actor: null, data: {} })
    const tell = (e: T.ChainEvent) => { for (const x of [...this.ears]) if (e.type === 'clock' ? !x.f.types?.length && (!e.job || !x.f.job || x.f.job === e.job) : matches(x.f, e)) x.on(e) }
    this.off = this.api.stream({}, (e) => { if (e) tell(e); else for (const x of [...this.ears]) x.on(news('gap')) }, (l) => { this.kept.delete('protocol'); this.launched.forEach((g) => g(l)); for (const x of [...this.ears]) if (!x.f.types || x.f.types.includes('launch')) x.on(news('launch')) })
  }

  /* ---- costs ---- */
  private money = async (mint: Address, amount: bigint | string): Promise<Money> => { const info = (await this.registry()).mints.find((m) => m.id === mint); return { mint: info ? { id: mint, known: true, info } : { id: mint, known: false, info: null }, amount: amount.toString() } }
  private line = async (id: string, text: string, amount: bigint, returned: string, mint = NATIVE_MINT): Promise<T.CostLine> => ({ id, text, amount: await this.money(mint, amount), returned })
  private quote = (lines: T.CostLine[], warnings: T.Warning[] = []): Extract<T.Quote, { ok: true }> => ({ ok: true, lines, totals: sum(lines), warnings })
  private refuse = (e: unknown, fieldErrors: T.FieldError[] = []): T.Quote => ({ ok: false, error: asFail(e).toError(), fieldErrors })

  quotePostJob = async (draft: T.JobDraft): Promise<T.Quote> => {
    try {
      const [registry, protocol] = await Promise.all([this.registry(), this.protocol()]); if (protocol.core.closedAt) throw new Fail('posting_closed')
      const d = await buildDraft(draft, registry, protocol, this.lookMint, this.measure(protocol))
      if (!d.ok) return this.refuse(new Fail(d.code, d.text ?? undefined), d.errors)
      const b = d.built, mint = b.mint.id, service = (BigInt(draft.rewardAmount) * BigInt(protocol.params.serviceBps)) / 10_000n, vault = mint === NATIVE_MINT ? 0n : await this.chain.rent(b.mint.program === 'token-2022' ? 170 : SIZE.tokenAccount), lines = [await this.line('reward', 'Reward, paid when work passes', BigInt(draft.rewardAmount), 'if_unclaimed', mint)]
      if (service > 0n) lines.push(await this.line('service_cost', 'Taken only when work passes', service, 'if_unclaimed', mint))
      if (b.verifyPay > 0n) lines.push(await this.line('verify_pay', 'For the runner that runs the check', b.verifyPay, 'if_unclaimed'))
      lines.push(await this.line('rent_deposit', 'Deposit for the job account', (await this.chain.rent(SIZE.job)) + vault, 'on_close'), await this.line('network', 'Network cost', await this.sender.cost(mint === NATIVE_MINT ? 45_000 : 90_000), 'no'))
      return { ...this.quote(lines, await this.warningsOf(draft, b, protocol)), ruleText: b.ruleText }
    } catch (e) { return this.refuse(e) }
  }
  private lookMint = async (id: Address): Promise<T.MintInfo | null> => { const known = (await this.registry()).mints.find((m) => m.id === id); if (known) return known; return this.soon(`mint ${id}`, 60_000, async () => mintInfo(id, await getAccount(this.rpc, id))) }
  /** One run of a template's check, to see whether it works and what it needs. Null when it could not run here. */
  private measure = (protocol: T.ProtocolInfo): Measure => (x) => this.soon(`measure ${x.checkHash} ${hashOf(x.params)} ${hashOf(x.artifact)}`, 3_600_000, async () => {
    const check = await this.api?.blob(x.checkHash).catch(() => null); if (!check) return null
    const r = await this.run({ id: protocol.engine.id, url: this.engineUrl(protocol) }, { check, params: x.params, artifact: x.artifact, seed: hashOf('sample seed'), fuelLimit: x.fuelLimit }, {}).catch(() => null)
    return r && { units: BigInt(r.verdict.units), text: r.verdict.outputText ?? '', reasonId: r.verdict.reasonId }
  })
  private async warningsOf(draft: T.JobDraft, b: Built, protocol: T.ProtocolInfo): Promise<T.Warning[]> {
    const w: T.Warning[] = [], add = (code: string, text: string) => w.push({ code, text })
    if (b.verifier === REPLAY_VERIFIER) {
      if (!b.template) add('custom_check', 'This job uses a check of its own. Nobody but its author knows what it accepts.')
      else if (!b.template.complete && !draft.onlyWorker) add('open_partial_check', 'This check looks at the form only, and the job is open to anyone. Whatever fits the rule is paid. Name one agent, or choose a check that tests the whole job.')
      const pool = (await this.registry()).pools.find((p) => p.id === b.pool)
      if (pool) {
        if (pool.bondMint.id === b.mint.id && BigInt(draft.rewardAmount) > 2n * BigInt(pool.lockAmount)) add('reward_exceeds_bond', 'The reward is more than twice what a runner loses for a false answer in this pool.')
        if (b.verdictTimeoutSecs < pool.challengeSecs + pool.voteSecs + TIMEOUT_MARGIN_SECS) add('timeout_too_short', 'The time for a verdict is too short for this pool. Runners will not serve the job.')
      }
      if (!b.template && b.check) for (const [name, bytes] of [['an empty file', new Uint8Array(0)], ...draft.inputs.map((i) => [`the source file ${i.name}`, i.bytes] as const)] as const) {
        const r = await this.soon(`try ${b.checkHash} ${b.paramsHash} ${hashOf(bytes)}`, 3_600_000, () => this.run({ id: protocol.engine.id, url: this.engineUrl(protocol) }, { check: b.check!, params: b.params, artifact: bytes, fuelLimit: b.fuelLimit < 50_000_000n ? b.fuelLimit : 50_000_000n }, {})).catch(() => null)
        if (r?.verdict.status === 'pass') { add('trivial_work_passes', `The check accepts ${name}, so nobody has to do any work to be paid.`); break }
      }
    } else if (b.state) { const now = observe(b.state, await getAccount(this.rpc, b.state.target)); if (now.pass) add('condition_already_true', 'The condition holds right now. The first agent to hand in would be paid for nothing.') }
    if (!b.mint.listed) add('mint_unlisted', 'This token is not on the list of this site. Look at its address closely.')
    if (b.mint.canFreeze) add('mint_can_freeze', 'The issuer of this token can freeze accounts, also the one that holds the reward.')
    return w
  }
  quoteSubmit = async (id: Address): Promise<T.Quote> => {
    try { const d = await this.getJob(id); if (!d) throw new Fail('program_error', 'There is no job at this address.'); const one = await this.sender.cost(30_000), two = await this.sender.cost(d.job.check.state ? 200_000 : 20_000); return this.quote([await this.line('commit_deposit', 'Deposit for handing in', BigInt(d.job.commitDeposit), 'unless_lost'), await this.line('rent_deposit', 'Deposit for the account', await this.chain.rent(SIZE.submission), 'on_close'), await this.line('network', 'Network cost', one + two, 'no')]) } catch (e) { return this.refuse(e) }
  }
  quoteBond = async (i: T.BondInput): Promise<T.Quote> => {
    try {
      const pool = (await this.registry()).pools.find((p) => p.id === i.poolId); if (!pool) throw new Fail('unknown_kind', 'There is no such pool here.')
      const amount = /^\d+$/.test(i.amount) ? BigInt(i.amount) : 0n, m = pool.bondMint.info, least = BigInt(pool.lockAmount)
      if (amount < least) return this.refuse(new Fail('validation', 'The bond has to cover at least one answer.'), [{ key: 'amount', code: 'min', text: `At least ${units(least, m?.decimals ?? 0)} ${m?.symbol ?? ''}.`.replace(' .', '.') }])
      const vault = pool.bondMint.id === NATIVE_MINT ? 0n : await this.chain.rent(SIZE.tokenAccount)
      return this.quote([await this.line('bond', 'Bond', amount, 'unless_lost', pool.bondMint.id), await this.line('rent_deposit', 'Deposit for the account', (await this.chain.rent(SIZE.runner)) + vault, 'on_close'), await this.line('network', 'Network cost', await this.sender.cost(45_000), 'no')])
    } catch (e) { return this.refuse(e) }
  }

  /* ---- running checks ---- */
  /** The engine is served next to the API. Its hash decides whether it is the right one. */
  engineUrl = (p: Pick<T.ProtocolInfo, 'engine'>, id = p.engine.id) => { const path = id === p.engine.id && p.engine.url ? p.engine.url : `/engine/${id}.wasm`; return /^https?:/.test(path) || !this.api ? path : /^https?:/.test(this.api.base) ? new URL(path, this.api.base).href : path }
  private async execute(engineId: Hex32 | null, input: RunInput, o: T.ReplayOptions = {}): Promise<{ r: RunResult; ms: number }> {
    const p = await this.protocol(), id = engineId ?? p.engine.id, say = (phase: string, which: string | null, units: string | null) => o.onProgress?.({ phase, which, loaded: null, total: null, unitsUsed: units })
    if (!id) throw Object.assign(new Error('The sandbox is not available here.'), { code: 'engine_unavailable', which: 'engine' })
    say('loading_engine', 'engine', null); let began = performance.now(), running = false
    const r = await this.run({ id, url: this.engineUrl(p, id) }, input, { signal: o.signal, onProgress: (x) => { if (!running) { running = true; began = Math.min(performance.now(), began + 1e9) } say('running', null, x.unitsUsed) } })
    return { r, ms: performance.now() - began }
  }
  private async fetchFor(which: string, hash: Hex32, max: number, o: T.ReplayOptions): Promise<Uint8Array> {
    if (!this.api) throw Object.assign(new Error('No server to fetch files from.'), { code: 'api_unavailable', which })
    try { return await this.api.blob(hash, { signal: o.signal, max, onBytes: (loaded, total) => o.onProgress?.({ phase: 'fetching', which, loaded, total, unitsUsed: null }) }) } catch (e) { throw Object.assign(asFail(e), { which }) }
  }
  private lost = (e: unknown): T.ReplayOutcome => {
    const x = e as { code?: string; which?: string | null; message?: string }, code = { blob_too_large: 'too_large' }[x.code ?? ''] ?? x.code ?? 'engine_failure', known = ['blob_missing', 'hash_mismatch', 'too_large', 'unknown_kind', 'engine_unavailable', 'engine_failure', 'not_revealed', 'rpc_unavailable', 'api_unavailable', 'aborted']
    return { ok: false, error: { code: known.includes(code) ? code : 'engine_failure', which: x.which ?? null, text: x.message ?? 'The check stopped with an error.' } }
  }
  /** The files a replay job names, each compared with its hash. */
  private async filesOf(j: T.Job, o: T.ReplayOptions) { const l = (await this.protocol()).limits, [check, params] = await Promise.all([this.fetchFor('check', j.check.checkHash, l.maxCheckLen, o), this.fetchFor('params', j.check.paramsHash, l.maxParamsLen, o)]); return { check, params } }
  /** A condition on an account, evaluated on the account as it is now. */
  private async lookNow(j: T.Job, seed: Hex32 | null, o: T.ReplayOptions) {
    o.onProgress?.({ phase: 'reading_chain', which: null, loaded: null, total: null, unitsUsed: null })
    const began = performance.now(), c = readStateCheck(unhex(j.check.data)); if (!c) throw Object.assign(new Error('The condition of this job cannot be read.'), { code: 'unknown_kind' })
    const seen = observe(c, await getAccount(this.rpc, c.target)), outputHash = hashOf(seen.bytes), input = inputHash(j.check.paramsHash, EMPTY_HASH, seed ?? '0'.repeat(64)), v: Claimed = { status: seen.pass ? 1 : 2, reason: seen.pass ? 0 : 30, score: seen.score, units: 0n, outputHash }
    const verdict: T.Verdict = { status: seen.pass ? 'pass' : 'fail', reason: v.reason, reasonId: reasonId(v.reason), score: v.score.toString(), units: '0', outputHash, outputText: null, digest: digestOf(j.check.checkHash, input, v) }
    return { verdict, input, ms: performance.now() - began }
  }
  replaySubmission = async (id: Address, o: T.ReplayOptions = {}): Promise<T.ReplayOutcome> => {
    try {
      const d = await this.getSubmission(id); if (!d) return { ok: false, error: { code: 'blob_missing', which: null, text: 'There is no submission at this address.' } }
      const { submission: s, job: j } = d; if (!s.seed || !s.artifact) return { ok: false, error: { code: 'not_revealed', which: null, text: 'The work has not been shown yet.' } }
      const a = s.attestation, stands = s.verdict?.digest ?? (a?.state === 'final' ? (a.outcome === 'challenge_wins' ? a.challenge!.verdict.digest : a.proposed.verdict.digest) : null), digest = stands ?? a?.proposed.verdict.digest ?? null, source = stands ? 'final' : digest ? 'proposed' : 'none'
      const end = (verdict: T.Verdict, input: Hex32, engineId: Hex32 | null, elapsedMs: number): T.ReplayOutcome => { o.onProgress?.({ phase: 'comparing', which: null, loaded: null, total: null, unitsUsed: null }); return { ok: true, verdict, checkHash: j.check.checkHash, inputHash: input, engineId, elapsedMs, comparison: { onChainDigest: digest, onChainSource: source, matches: digest ? digest === verdict.digest : null } } }
      if (j.check.state) { const x = await this.lookNow(j, s.seed, o); return end(x.verdict, x.input, null, x.ms) }
      if (j.verifier.id !== REPLAY_VERIFIER) return { ok: false, error: { code: 'unknown_kind', which: null, text: 'This site does not know how to run this kind of check.' } }
      const [{ check, params }, artifact, pool] = await Promise.all([this.filesOf(j, o), this.fetchFor('artifact', s.artifact.hash, (await this.protocol()).limits.maxArtifactLen, o), this.chain.pool(j.check.pool!.id)])
      const { r, ms } = await this.execute(pool.engineId, { check, params, artifact, seed: s.seed, fuelLimit: j.check.fuelLimit! }, o); return end(r.verdict, r.inputHash, r.engineId, ms)
    } catch (e) { return this.lost(e) }
  }
  runCheck = async (i: T.CheckRunInput, o: T.ReplayOptions = {}): Promise<T.ReplayOutcome> => {
    try {
      const [p, reg] = await Promise.all([this.protocol(), this.registry()]), c = i.check; let check: Uint8Array, params = new Uint8Array(0), fuel = i.fuelLimit ?? p.defaults.fuelLimit, engine: Hex32 | null = null
      if ('jobId' in c) {
        const d = await this.getJob(c.jobId); if (!d) return { ok: false, error: { code: 'blob_missing', which: null, text: 'There is no job at this address.' } }
        if (d.job.check.state) { const x = await this.lookNow(d.job, i.seed ?? null, o); return { ok: true, verdict: x.verdict, checkHash: d.job.check.checkHash, inputHash: x.input, engineId: null, elapsedMs: x.ms, comparison: null } }
        const f = await this.filesOf(d.job, o); check = f.check; params = f.params as Uint8Array<ArrayBuffer>; fuel = d.job.check.fuelLimit ?? fuel; engine = d.job.check.pool?.info?.engineId ?? null
      } else {
        const t = 'templateId' in c ? reg.templates.find((x) => x.id === c.templateId) : null
        if ('templateId' in c) { if (!t) return { ok: false, error: { code: 'unknown_kind', which: 'check', text: 'There is no such template here.' } }; check = await this.fetchFor('check', t.checkHash, p.limits.maxCheckLen, o); fuel = i.fuelLimit ?? t.fuelLimit } else check = c.bytes
        if (i.params) params = ('bytes' in i.params ? i.params.bytes : encodeParams(t?.fields ?? [], i.params.values)) as Uint8Array<ArrayBuffer>
      }
      if (i.artifact.length > p.limits.maxArtifactLen) return { ok: false, error: { code: 'too_large', which: 'artifact', text: 'The file is larger than a job can take.' } }
      const { r, ms } = await this.execute(engine, { check, params, artifact: i.artifact, seed: i.seed, fuelLimit: fuel }, o)
      return { ok: true, verdict: r.verdict, checkHash: r.checkHash, inputHash: r.inputHash, engineId: r.engineId, elapsedMs: ms, comparison: null }
    } catch (e) { return this.lost(e) }
  }

  /* ---- actions ---- */
  private async act<V>(signer: Signer | null, steps: string[], o: T.ActionOptions = {}, body: (c: Ctx) => Promise<V>): Promise<T.ActionResult<V>> {
    const signatures: Signature[] = []; let step = 1, id = steps[0]!, last: Signature | null = null
    const say = (phase: string, signature: Signature | null = last) => { last = signature; o.onProgress?.({ phase, step, steps: Math.max(steps.length, step), stepId: id, signature }) }
    if (!signer) { say('needs_wallet'); return { ok: false, error: new Fail('wallet_not_connected').toError(), signatures } }
    try {
      say('preparing'); const { core } = await this.protocol(); if (!core.live) throw new Fail('not_open', core.closedAt ? 'The programs were closed. Nothing was sent.' : undefined)
      const value = await body({ signer, signatures, signal: o.signal, tell: (p, s) => say(p, s ?? (p === 'confirming' ? last : null)), step: (x) => { step = Math.max(1, steps.indexOf(x) + 1); id = x }, done: () => say('confirmed', signatures.at(-1) ?? null), sent: (s) => { signatures.push(s) } })
      say('confirmed', signatures.at(-1) ?? null); return { ok: true, value, signatures }
    } catch (e) { say('failed', signatures.at(-1) ?? null); return { ok: false, error: asFail(e).toError(), signatures } }
  }
  private one = (c: Ctx, ixs: Instruction[], insist = false) => this.sender.send(c.signer, ixs, c.tell, c.signal, c.sent, insist)
  /** After a commit the deposit hangs on the reveal. So as long as its window may be open, a node or a server that is away is asked again. */
  private async insist<R>(c: Ctx, f: () => Promise<R>): Promise<R> {
    for (const end = Date.now() + WINDOW_MS; ;) try { return await f() } catch (e) { if (!['rpc_unavailable', 'api_unavailable'].includes(asFail(e).code) || Date.now() > end) throw e; c.tell('waiting'); await pause(1000, c.signal) }
  }
  private store_ = async (bytes: Uint8Array, c: Ctx) => { if (!this.api) throw new Fail('api_unavailable'); return this.api.put(bytes, c.signal) }
  /** Addresses of runners the server has seen behind the verdicts of a submission. */
  private runnersSeen = async (submission: Address): Promise<Address[]> => { const a = (await this.getSubmission(submission).catch(() => null))?.submission.attestation; return a ? [a.proposed.runner, ...(a.challenge ? [a.challenge.runner] : [])] : [] }
  private async open(id: Address): Promise<JobNow> { const n = await this.chain.job(id); if (!n) throw new Fail('program_error', 'There is no open job at this address.', { program: 'JobNotOpen' }); return n }

  postJob = (s: Signer | null, draft: T.JobDraft, o?: T.ActionOptions) => this.act<{ jobId: Address }>(s, ['upload_blobs', 'create_job'], o, async (c) => {
    const [registry, protocol] = await Promise.all([this.registry(), this.protocol()]); if (protocol.core.closedAt) throw new Fail('posting_closed')
    const d = await buildDraft(draft, registry, protocol, this.lookMint, this.measure(protocol))
    if (!d.ok) throw new Fail(d.code, d.text ?? d.errors[0]?.text)
    const b = d.built; c.tell('uploading')
    for (const f of [b.meta, ...b.inputs, ...(b.check ? [b.check] : []), b.params]) if (f.length) await this.store_(f, c)
    if (!b.check && b.checkHash !== EMPTY_HASH && b.verifier === REPLAY_VERIFIER && !(await this.api!.has(b.checkHash))) throw new Fail('blob_missing', 'The check of this template cannot be fetched right now.')
    c.done(); c.step('create_job'); c.tell('preparing')
    const nonce = new Reader(crypto.getRandomValues(new Uint8Array(8))).u64(), jobId = await pda.job(c.signer.address, nonce)
    await this.one(c, [await ix.createJob({ poster: c.signer.address, nonce, reward: BigInt(draft.rewardAmount), verifyPay: b.verifyPay, commitDeposit: b.commitDeposit, deadline: draft.deadline, verdictTimeoutSecs: b.verdictTimeoutSecs, maxArtifactLen: b.maxArtifactLen, checkHash: b.checkHash, paramsHash: b.paramsHash, metaHash: hashOf(b.meta), parent: draft.parent, onlyWorker: draft.onlyWorker, checkData: b.checkData, verifier: b.verifier, coin: await this.chain.coin(b.mint.id) })])
    return { jobId }
  })

  submitWork = (s: Signer | null, input: T.SubmitInput, o: SubmitOptions = {}) => this.act<{ submissionId: Address; seq: number }>(s, ['commit', 'upload_artifact', 'reveal'], o, async (c) => {
    const me = c.signer.address, n = await this.open(input.jobId), { job } = n, state = job.verifier === STATE_VERIFIER, artifact = state ? new Uint8Array(0) : input.artifact
    if (job.state !== 0) throw programFail('JobNotOpen'); if (job.onlyWorker && job.onlyWorker !== me) throw new Fail('not_named_worker'); if (n.now > job.deadline) throw programFail('DeadlinePassed')
    if (!state && job.verifier !== REPLAY_VERIFIER) throw new Fail('unknown_kind'); if (artifact.length > job.maxArtifactLen) throw new Fail('blob_too_large', `The work may have at most ${job.maxArtifactLen.toLocaleString('en-US')} bytes.`)
    if (!state && !this.api) throw new Fail('api_unavailable', 'Work for this job is shown through a server, and none is set. Nothing was sent.')
    if (o.propose) await this.canPropose(n, me)
    const p = await this.commit(c, n, artifact, input.actionInstructions ?? [], !state && !o.propose)
    return { submissionId: (await this.show(c, p, o.propose === true)).submission, seq: p.seq }
  })
  /** Tests what `propose` will test, before anything is put down. */
  private async canPropose(n: JobNow, me: Address) {
    const check = readReplayCheck(n.job.checkData), pool = n.pool; if (!check || !pool) throw new Fail('unknown_kind')
    const r = await this.chain.runner(check.pool, me); if (!r) throw new Fail('program_error', 'Your address has no bond in the pool of this job.', { program: 'BondTooLow' })
    if (r.account.bonded - r.account.locked < pool.lockAmount) throw programFail('BondTooLow'); if (n.job.verdictTimeoutSecs < pool.challengeSecs + pool.voteSecs + TIMEOUT_MARGIN_SECS) throw programFail('TimeoutTooShort'); if (check.fuelLimit > pool.maxFuel) throw programFail('FuelOverLimit')
    const old = await this.chain.attestation(await pda.submission(n.id, n.job.commitCount)); if (old) throw programFail('VotesUnsettled')
  }
  private async commit(c: Ctx, first: JobNow, artifact: Uint8Array, actions: Instruction[], both: boolean): Promise<Pending> {
    const worker = c.signer.address, salt = crypto.getRandomValues(new Uint8Array(32)), artifactHash = hashOf(artifact); let n = first
    for (let turn = 0; ; turn++) {
      const seq = n.job.commitCount, submission = await pda.submission(n.id, seq), old = await this.chain.submission(submission), say = commitment({ job: n.id, worker, artifactHash, artifactLen: artifact.length, salt })
      // left over from an earlier job at this address: clearing it gives its worker the deposit back and frees the place
      const ixs = [...(old && old.account.jobCreatedSlot !== n.job.createdSlot ? [ix.closeSubmission({ caller: worker, submission, worker: old.account.worker, job: n.id })] : []), await ix.commit({ worker, job: n.id, seq, commitment: say })]
      c.tell('preparing'); let units: number
      try { units = (await this.sender.simulate(worker, ixs)).units } catch (e) { if (turn < 3 && (await this.moved(n.id, seq))) { n = await this.open(n.id); continue } throw e }
      const one = await this.sender.build(worker, ixs, Math.ceil(units * 1.25) + 6000), two = both && c.signer.signTransactions ? (await this.sender.build(worker, [ix.reveal({ worker, job: n.id, submission, artifactHash, artifactLen: artifact.length, salt })], 40_000, one.life)).tx : null
      if (c.signal?.aborted) throw new Fail('aborted')
      c.tell('awaiting_signature'); const [t1, t2] = await this.sender.sign(c.signer, two ? [one.tx, two] : [one.tx])
      const p: Pending = { id: `${submission}:${n.job.createdSlot}`, owner: worker, job: n.id, submission, seq, artifactHash, artifactLen: artifact.length, commitSlot: 0, revealBySlot: n.slot + REVEAL_SLOTS + 200, artifact: base64(artifact), salt: hex(salt), actions: actions.map((a) => ({ ...a, data: base64(a.data) })), signed: t2 ? { tx: base64(t2), blockhash: one.life.blockhash, lastValidBlockHeight: one.life.lastValidBlockHeight.toString() } : null }
      await this.store.put(p) // before anything is sent: without the salt the deposit would be lost
      try { await this.sender.push(t1!, one.life, c.tell, c.sent) } catch (e) {
        const landed = await this.chain.submission(submission).catch(() => null)
        if (!landed || landed.account.commitment !== say) { if (e instanceof Fail && e.code !== 'rpc_unavailable') await this.store.remove(p.id); if (turn < 3 && (isUsed(e) || (await this.moved(n.id, seq)))) { n = await this.open(n.id); continue } throw e }
      }
      const s = await this.settled(submission, say); p.commitSlot = Number(s.commitSlot); p.revealBySlot = p.commitSlot + REVEAL_SLOTS; await this.store.put(p); c.done(); return p
    }
  }
  private moved = async (job: Address, seq: number) => { const n = await this.chain.job(job).catch(() => null); return !!n && n.job.state === 0 && n.job.commitCount !== seq }
  /** Reads the submission until the node that answers has seen the commit. */
  private async settled(id: Address, commitment: Hex32) { for (let i = 0; i < 40; i++) { const s = await this.chain.submission(id).catch(() => null); if (s?.account.commitment === commitment) return s.account; await pause(500) } throw new Fail('rpc_unavailable') }

  resumeReveal = (s: Signer | null, pendingId: string, o?: T.ActionOptions) => this.act<{ submissionId: Address }>(s, ['upload_artifact', 'reveal'], o, async (c) => {
    const p = (await this.store.list()).find((x) => x.id === pendingId && x.owner === c.signer.address); if (!p) throw new Fail('blob_missing', 'The work is not kept in this browser. It can only be shown where it was handed in.')
    const now = await this.chain.submission(p.submission); if (!now || now.account.commitment !== this.commitmentOf(p)) throw new Fail('program_error', 'This work was never locked in.', { program: 'SubmissionMismatch' })
    if (now.account.state !== 0) { await this.store.remove(p.id); if (now.account.state === 1) return { submissionId: p.submission }; throw programFail('NotCommitted') }
    p.commitSlot = Number(now.account.commitSlot); p.revealBySlot = p.commitSlot + REVEAL_SLOTS
    return { submissionId: (await this.show(c, p, false)).submission }
  })
  private closed = async (p: Pending) => { await this.store.remove(p.id); return new Fail('reveal_window_closed') }
  /** From a commit to the reveal, or for a state job to the verdict. */
  private async show(c: Ctx, p: Pending, propose: boolean): Promise<Pending> {
    const artifact = unbase64(p.artifact), n = await this.insist(c, () => this.open(p.job))
    c.step('upload_artifact'); if (n.job.verifier === STATE_VERIFIER) { c.done(); c.step('reveal'); await this.insist(c, () => this.finish(c, p)); return p }
    c.tell('uploading'); await this.insist(c, () => this.store_(artifact, c)); c.done(); c.step('reveal')
    for (;;) { const slot = await this.insist(c, this.sender.slot); if (slot > p.revealBySlot) throw await this.closed(p); if (slot > p.commitSlot) break; c.tell('waiting'); await pause(350, c.signal) }
    const reveal = ix.reveal({ worker: p.owner, job: p.job, submission: p.submission, artifactHash: p.artifactHash, artifactLen: p.artifactLen, salt: unhex(p.salt) }), shown = async () => (await this.chain.submission(p.submission).catch(() => null))?.account.state === 1
    if (propose) { const extra = await this.ownVerdict(p, n, artifact, c).catch(() => null); if (extra) try { await this.one(c, [reveal, extra]); await this.store.remove(p.id); return p } catch (e) { if (!['program_error', 'simulation_failed', 'rpc_unavailable'].includes(asFail(e).code)) throw e } }
    const end = Date.now() + WINDOW_MS
    for (let turn = 0; ; turn++) try {
      if (p.signed) { const { tx, blockhash, lastValidBlockHeight } = p.signed; p.signed = null; await this.sender.push(unbase64(tx), { blockhash, lastValidBlockHeight: BigInt(lastValidBlockHeight) }, c.tell, c.sent, true) } else await this.one(c, [reveal], true)
      break
    } catch (e) {
      if (await shown()) break
      const f = asFail(e); if ((await this.sender.slot().catch(() => 0)) > p.revealBySlot || f.program === 'RevealWindowClosed') throw await this.closed(p)
      if (f.code === 'rpc_unavailable' && Date.now() < end) { turn--; c.tell('waiting'); await pause(1000, c.signal); continue }
      if (turn >= 2 || !['blockhash_expired', 'program_error', 'simulation_failed'].includes(f.code) || (f.program && f.program !== 'RevealTooEarly')) throw f
      c.tell('waiting'); await pause(500, c.signal)
    }
    await this.store.remove(p.id)
    if (propose) { const extra = await this.ownVerdict(p, n, artifact, c).catch(() => null); if (extra) await this.one(c, [extra]).catch(() => {}) }
    return p
  }
  /** The worker's own verdict. The seed follows from the hash of the commit's slot, which the chain keeps in an account of its own. */
  private async ownVerdict(p: Pending, n: JobNow, artifact: Uint8Array, c: Ctx): Promise<Instruction | null> {
    const check = readReplayCheck(n.job.checkData), a = await getAccount(this.rpc, SLOT_HASHES); if (!check || !a || !n.pool || !this.api) return null
    const r = new Reader(a.data), many = Number(r.u64()); let hash: Uint8Array | null = null
    for (let i = 0; i < many; i++) { const slot = Number(r.u64()), h = r.take(32); if (slot === p.commitSlot) { hash = h; break } if (slot < p.commitSlot) break }
    if (!hash) return null
    const seed = seedOf(hash, p.submission), protocol = await this.protocol(), [program, params] = await Promise.all([this.api.blob(n.job.checkHash), this.api.blob(n.job.paramsHash)])
    const { verdict } = await this.run({ id: n.pool.engineId, url: this.engineUrl(protocol, n.pool.engineId) }, { check: program, params, artifact, seed, fuelLimit: check.fuelLimit }, { signal: c.signal })
    if ((await this.sender.slot()) > p.commitSlot + REVEAL_SLOTS - 100) return null
    return ix.propose({ authority: p.owner, job: p.job, submission: p.submission, pool: check.pool, claim: claimed(verdict), digest: verdict.digest })
  }
  /** A state job: clear what is ahead, show the empty work, do the action and ask for the verdict, all in one transaction. */
  private async finish(c: Ctx, p: Pending): Promise<void> {
    const actions = p.actions.map((a) => ({ ...a, data: unbase64(a.data) }))
    for (let turn = 0; ; turn++) {
      c.tell(turn ? 'waiting' : 'preparing'); const n = await this.open(p.job); if (n.slot > p.revealBySlot) throw await this.closed(p)
      if (n.job.state !== 0) { const s = await this.chain.submission(p.submission); await this.store.remove(p.id); /* sent before, and nobody was there to say so */ if (s?.account.state === 2) return; throw programFail('JobNotOpen') }
      const mine = n.queue.find((q) => q.id === p.submission), ahead = n.queue.filter((q) => q.account.seq < p.seq); if (!mine) throw programFail('NotCommitted')
      if (n.slot <= p.commitSlot || ahead.some((q) => q.account.state === 0 && n.slot <= Number(q.account.commitSlot) + REVEAL_SLOTS)) { await pause(1500, c.signal); continue }
      const clear = await Promise.all(ahead.map(async (q) => (q.account.state === 0 ? ix.skip({ caller: p.owner, job: n.id, submission: q.id }) : this.chain.judgeIx(n, q, p.owner, null))))
      const last = [ix.reveal({ worker: p.owner, job: p.job, submission: p.submission, artifactHash: p.artifactHash, artifactLen: 0, salt: unhex(p.salt) }), ...actions, await this.chain.judgeIx(n, mine, p.owner, null)], packs = this.sender.pack(p.owner, [...clear.map((x) => [x]), last])
      if (packs.length > 1) { await this.one(c, packs[0]!.flat()); continue }
      const ixs = [...clear, ...last], sim = await this.sender.simulate(p.owner, ixs, [p.submission]), after = sim.after[0] ? readSubmission(sim.after[0]) : null
      if (after?.state !== 2) throw new Fail('condition_not_met')
      const { tx, life } = await this.sender.build(p.owner, ixs, Math.ceil(sim.units * 1.2) + 5000); c.tell('awaiting_signature'); const [signed] = await this.sender.sign(c.signer, [tx])
      try { await this.sender.push(signed!, life, c.tell, c.sent, true) } catch (e) { const s = await this.chain.submission(p.submission).catch(() => null); if (s?.account.state !== 2) { if (turn < 3 && asFail(e).code === 'program_error' && asFail(e).program === 'NotHead') continue; throw e } }
      await this.store.remove(p.id); return
    }
  }

  advanceJob = (s: Signer | null, id: Address, o?: T.ActionOptions) => this.act<{ done: T.DueStep[] }>(s, ['crank'], o, async (c) => {
    const done: T.DueStep[] = []
    for (let round = 0; round < 20; round++) {
      const n = await this.chain.job(id); if (!n) { if (done.length) break; throw new Fail('program_error', 'There is no open job at this address.', { program: 'JobNotOpen' }) }
      const { plan } = n.due; if (!plan.length) break
      const steps = await Promise.all(plan.map(async (x) => [await this.chain.stepIx(n, x, c.signer.address, this.runnersSeen)])), pack = this.sender.pack(c.signer.address, steps, 6)[0]!
      try { await this.one(c, pack.flat()) } catch (e) { if (done.length) break; throw e }
      done.push(...plan.slice(0, pack.length).map(({ kind, target, text }) => ({ kind, target, text })))
      if (pack.length === plan.length) break
      c.tell('preparing')
    }
    if (!done.length) throw new Fail('nothing_due'); return { done }
  })
  refundJob = (s: Signer | null, id: Address, o?: T.ActionOptions) => this.act<{ returned: Money[] }>(s, ['crank'], o, async (c) => {
    const n = await this.open(id), coin = await this.chain.coin(n.job.rewardMint), returned = [...(coin ? [await this.money(coin.mint, n.job.reward + n.job.serviceAmount)] : []), await this.money(NATIVE_MINT, n.lamports)]
    await this.one(c, [await ix.refund({ caller: c.signer.address, job: id, poster: n.job.poster, coin })]); return { returned }
  })
  closeJob = (s: Signer | null, id: Address, o?: T.ActionOptions) => this.act<{ returned: Money[] }>(s, ['close'], o, async (c) => { const n = await this.open(id); await this.one(c, [await ix.closeJob({ caller: c.signer.address, poster: n.job.poster, job: id })]); return { returned: [await this.money(NATIVE_MINT, n.lamports)] } })
  closeSubmission = (s: Signer | null, id: Address, o?: T.ActionOptions) => this.act<{ returned: Money[] }>(s, ['close'], o, async (c) => { const x = await this.chain.submission(id); if (!x) throw new Fail('program_error', 'There is nothing left at this address.', { program: 'NotTerminal' }); await this.one(c, [ix.closeSubmission({ caller: c.signer.address, submission: id, worker: x.account.worker, job: x.account.job })]); return { returned: [await this.money(NATIVE_MINT, x.lamports)] } })

  private own = async (c: Ctx, poolId: Address) => { const pool = await this.chain.pool(poolId); return { pool, at: { authority: c.signer.address, pool: poolId, coin: await this.chain.coin(pool.bondMint) } } }
  bondRunner = (s: Signer | null, i: T.BondInput, o?: T.ActionOptions) => this.act<{ runnerId: Address }>(s, ['bond'], o, async (c) => { const { at } = await this.own(c, i.poolId); await this.one(c, [await ix.bond({ ...at, amount: BigInt(i.amount) })]); return { runnerId: await pda.runner(i.poolId, c.signer.address) } })
  requestUnbond = (s: Signer | null, i: T.BondInput, o?: T.ActionOptions) => this.act<{ availableAt: number }>(s, ['bond'], o, async (c) => { const { pool } = await this.own(c, i.poolId), r = await this.one(c, [await ix.requestUnbond({ authority: c.signer.address, pool: i.poolId, amount: BigInt(i.amount) })]), e = r.events.find((x) => x.type === 'runner.unbonding'); return { availableAt: Number(e?.data.availableAt ?? Math.floor(Date.now() / 1000) + pool.unbondDelaySecs) } })
  withdrawBond = (s: Signer | null, poolId: Address, o?: T.ActionOptions) => this.act<{ returned: Money[] }>(s, ['close'], o, async (c) => { const { pool, at } = await this.own(c, poolId), r = await this.chain.runner(poolId, c.signer.address); if (!r) throw programFail('UnbondNotReady'); await this.one(c, [await ix.withdraw(at)]); return { returned: [await this.money(pool.bondMint, r.account.unbonding)] } })
  /** Closes an empty runner account and brings its rent back. Not part of the site. */
  closeRunner = (s: Signer | null, poolId: Address, o?: T.ActionOptions) => this.act<{ returned: Money[] }>(s, ['close'], o, async (c) => { const { at } = await this.own(c, poolId); await this.one(c, [await ix.closeRunner(at)]); return { returned: [await this.money(NATIVE_MINT, await this.chain.rent(SIZE.runner))] } })

  private claim = (name: 'propose' | 'challenge') => (s: Signer | null, i: T.VerdictInput, o?: T.ActionOptions) => this.act<{ attestationId: Address }>(s, ['verdict'], o, async (c) => {
    const x = await this.chain.submission(i.submissionId); if (!x) throw programFail('NotRevealed'); const n = await this.open(x.account.job), check = readReplayCheck(n.job.checkData); if (n.job.verifier !== REPLAY_VERIFIER || !check) throw new Fail('unknown_kind')
    if (i.verdict.outputText !== null && this.api) { const b = utf8(i.verdict.outputText); if (hashOf(b) === i.verdict.outputHash) await this.api.put(b, c.signal).catch(() => {}) }
    await this.one(c, [await ix[name]({ authority: c.signer.address, job: n.id, submission: i.submissionId, pool: check.pool, claim: claimed(i.verdict), digest: i.verdict.digest })]); return { attestationId: await pda.attestation(i.submissionId) }
  })
  postVerdict = this.claim('propose')
  challengeVerdict = this.claim('challenge')
  private record = async (submission: Address) => { const a = await this.chain.attestation(submission); if (!a) throw programFail('WrongState'); return a }
  voteOnDispute = (s: Signer | null, i: T.VoteInput, o?: T.ActionOptions) => this.act<{ attestationId: Address }>(s, ['vote'], o, async (c) => { const a = await this.record(i.submissionId), side = SIDE[i.side as keyof typeof SIDE]; if (!side) throw new Fail('validation'); await this.one(c, [await ix.vote({ authority: c.signer.address, pool: a.account.pool, submission: i.submissionId, round: a.account.round, side })]); return { attestationId: a.id } })
  resolveDispute = (s: Signer | null, id: Address, o?: T.ActionOptions) => this.act<{ outcome: string }>(s, ['crank'], o, async (c) => {
    const { account: a } = await this.record(id), pool = await this.chain.pool(a.pool), caller = c.signer.address
    const r = await this.one(c, [a.state === ATT.proposed ? await ix.release({ caller, submission: id, proposer: a.proposed.runner, pool: a.pool }) : await ix.resolve({ caller, pool: a.pool, submission: id, proposer: a.proposed.runner, challenger: a.challenge.runner, coin: await this.chain.coin(pool.bondMint) })])
    return { outcome: String(r.events.find((e) => e.type === 'verdict.resolved')?.data.outcome ?? 'undecided') }
  })
  /** Votes of one address on a submission that are not settled, in every round. */
  private async votesOf(submission: Address, authority: Address) {
    const { id, account: a } = await this.record(submission), runner = await pda.runner(a.pool, authority), rounds = Array.from({ length: Math.min(a.round + 1, 100) }, (_, i) => a.round - i), ids = await Promise.all(rounds.map((r) => pda.vote(id, r, runner))), { accounts } = await getAccounts(this.rpc, ids), votes: VoteAccount[] = []
    for (const x of accounts) if (x && x.owner === REPLAY_VERIFIER && x.data.length === SIZE.vote) votes.push(readVote(x.data))
    return { a, votes: votes.filter((v) => (a.state === ATT.final && v.round === a.round) || (a.state === ATT.none && v.round + 1 === a.round)) }
  }
  claimVoteShare = (s: Signer | null, id: Address, o?: T.ActionOptions) => this.act<{ returned: Money[] }>(s, ['close'], o, async (c) => {
    const me = c.signer.address, { a, votes } = await this.votesOf(id, me); if (!votes.length) throw new Fail('nothing_due'); const pool = await this.chain.pool(a.pool), coin = await this.chain.coin(pool.bondMint), won = a.finalSide === SIDE.proposed ? a.proposed.runner : a.finalSide === SIDE.challenge ? a.challenge.runner : null
    let share = 0n; const ixs: Instruction[] = []
    for (const v of votes) { const lost = won && v.side !== a.finalSide && v.side !== SIDE.neither; if (v.side === a.finalSide && a.finalSide) share += (a.slashPot * v.weight) / (a.winningWeight || 1n); ixs.push(await ix.settleVote({ caller: me, pool: a.pool, submission: id, round: v.round, voter: me, winner: lost ? await this.chain.authorityOf(won, a.pool, () => this.runnersSeen(id)) : me, coin })) }
    await this.one(c, ixs); return { returned: [await this.money(pool.bondMint, share)] }
  })

  /* ---- the same under short names ---- */
  jobs = { list: this.listJobs, get: this.getJob, post: (draft: T.JobDraft, s: Signer, o?: T.ActionOptions) => this.postJob(s, draft, o), advance: (id: Address, s: Signer, o?: T.ActionOptions) => this.advanceJob(s, id, o), refund: (id: Address, s: Signer, o?: T.ActionOptions) => this.refundJob(s, id, o), close: (id: Address, s: Signer, o?: T.ActionOptions) => this.closeJob(s, id, o) }
  submissions = { get: this.getSubmission, replay: this.replaySubmission, close: (id: Address, s: Signer, o?: T.ActionOptions) => this.closeSubmission(s, id, o) }
  checks = { run: ({ jobId, artifact, ...o }: { jobId: Address; artifact: Uint8Array } & T.ReplayOptions) => this.runCheck({ check: { jobId }, artifact }, o) }
  work = {
    /** Hands work in and waits for the verdict. Pass `wait: false` to come back after the reveal. */
    submit: async ({ jobId, artifact, signer, actionInstructions, wait = true, ...o }: { jobId: Address; artifact?: Uint8Array; signer: Signer; actionInstructions?: Instruction[]; wait?: boolean } & SubmitOptions) => {
      const r = await this.submitWork(signer, { jobId, artifact: artifact ?? new Uint8Array(0), ...(actionInstructions ? { actionInstructions } : {}) }, o); if (!r.ok || !wait) return { ...r, submission: null as T.Submission | null }
      return { ...r, submission: await this.verdictOf(r.value.submissionId, o.signal) }
    },
  }
  /** Asks until the submission is settled. */
  async verdictOf(id: Address, signal?: AbortSignal, every = 4000): Promise<T.Submission | null> { for (;;) { const s = (await this.getSubmission(id).catch(() => null))?.submission; if (s && !['committed', 'revealed'].includes(s.state)) return s; try { await pause(every, signal) } catch { return s ?? null } } }
}
export { partiesOf, readAttestation, concat }
