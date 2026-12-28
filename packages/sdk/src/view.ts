/**
 * From chain to screen: turns accounts, events, blobs and the registry into the types of docs/INTERFACE.md, following DESIGN.md section 12.
 *
 * A `World` holds what is known. `putAccount` and `putEvent` feed it, the functions below read it. Nothing here asks a network, so the server's
 * index and the SDK without a server give the same answers. An account that is gone is rebuilt from its events, always, so an index that watched
 * it live and one that was built from history afterwards agree.
 */
import { EMPTY_HASH, Reader, hex, text, unbase64, unhex } from './bytes.ts'
import { type Due, type Observed, dueOf, isLeftover, observe } from './due.ts'
import { reasonId } from './engine.ts'
import { ATT, type AttestationAccount, type Claim, JOB_STATE, type JobAccount, type PoolAccount, type RunnerAccount, SIDE, STATE_MODES, STATE_OPS, SUB_STATE, type StateCondition, type SubmissionAccount, type VoteAccount, kindOf, readAttestation, readJob, readPool, readReplayCheck, readRunner, readStateCheck, readSubmission, readVote } from './layout.ts'
import { CORE, FORCE_EXPIRE_FACTOR, HEAD_WAIT_SECS, NATIVE_MINT, REPLAY_VERIFIER, REVEAL_SLOTS, STATE_VERIFIER, TIMEOUT_MARGIN_SECS, TOKEN, TOKEN_2022, pda } from './programs.ts'
import type { Rpc } from './rpc.ts'
import type { AccountView, Address, Attestation, BlobStatus, ChainEvent, Claimable, EventFilter, EventQuery, Hex32, Job, JobDetail, JobInput, JobMeta, JobPage, JobQuery, JobTypeInfo, MintInfo, Money, Page, PoolInfo, Ref, Registry, Runner, RunnerDetail, RunnerQuery, Stats, Submission, SubmissionDetail, TemplateInfo, TimelineEntry, Verdict, VerdictClaim, VerifierInfo, Warning, Worker, WorkerDetail, WorkerQuery } from './types.ts'

/* ---------- what is known ---------- */

/** What a front end lists: the registry files. Pools and on-chain facts are added from the world. */
export interface RegistryData { version: number; updatedAt: number; verifiers: VerifierInfo[]; mints: MintInfo[]; templates: TemplateInfo[]; jobTypes: JobTypeInfo[] }
/** A blob by its hash. `bytes` is all of it while it is no longer than `WHOLE`, else its beginning. */
export interface BlobFacts { len: number; bytes: Uint8Array }
export const WHOLE = 262_144
/** The condition of a job as one sentence. `params` is the decoded parameter object when there is one. */
export type RuleText = (x: { job: JobAccount; template: TemplateInfo | null; params: Record<string, unknown> | null }) => string | null
export interface PoolPolicy {
  /** Pools the front end lists besides the default one. */
  listed: Address[]
  defaultPool: Address | null
  /** Takes over as the default once this many of its runners can stand behind a verdict. */
  tokenPool: Address | null; tokenPoolMinRunners: number
  engineId: Hex32 | null
}
interface Kept<T> { account: T; lamports: bigint; slot: number }
/** `was` is what the events add up to, kept until the next one. */
interface JobRecord { id: Address; live: Kept<JobAccount> | null; slot: number; events: ChainEvent[]; subs: Map<number, Address>; was?: JobAccount | null }
interface SubRecord { id: Address; job: Address; live: Kept<SubmissionAccount> | null; slot: number; events: ChainEvent[]; was?: SubmissionAccount | null }
export interface World {
  clock: { now: () => number; slot: () => number; msPerSlot: number }
  registry: RegistryData; pool: PoolPolicy; rule: RuleText
  /** Null: the store does not have it. */
  blob: (hash: Hex32) => BlobFacts | null
  blobUrl: (hash: Hex32) => string
  /** Whether the condition of a state job holds now, by its `checkData` as hex. Fill it with `conditionNow`. */
  holds: Map<string, boolean>
  immutable: (program: Address) => boolean
  mints: Map<Address, MintInfo>
  /** Slot up to which everything is in. */
  slot: number
  /** Counts the changes of pools and runners. */
  changes: number
  jobs: Map<Address, JobRecord>; subs: Map<Address, SubRecord>
  /** By submission. */
  attestations: Map<Address, Kept<AttestationAccount> & { id: Address }>
  pools: Map<Address, Kept<PoolAccount>>; runners: Map<Address, Kept<RunnerAccount>>; votes: Map<Address, Kept<VoteAccount>>
  /** Runner account to authority, also for runners that are gone. */
  authorities: Map<Address, Address>
  attestationIds: Map<Address, Address>
  /** In chain order. */
  events: ChainEvent[]; ids: Set<string>
}
export function createWorld(o: Partial<Pick<World, 'clock' | 'pool' | 'rule' | 'blob' | 'blobUrl' | 'immutable'>> & { registry: RegistryData }): World {
  return {
    clock: { now: () => Math.floor(Date.now() / 1000), slot: () => 0, msPerSlot: 218 }, pool: { listed: [], defaultPool: null, tokenPool: null, tokenPoolMinRunners: 2, engineId: null }, rule: () => null, blob: () => null, blobUrl: (h) => `/api/v1/blobs/${h}`, immutable: () => true, ...o,
    holds: new Map(), mints: new Map(o.registry.mints.map((m) => [m.id, m])), slot: 0, changes: 0, jobs: new Map(), subs: new Map(), attestations: new Map(), pools: new Map(), runners: new Map(), votes: new Map(), authorities: new Map(), attestationIds: new Map(), events: [], ids: new Set(),
  }
}

const parts = (id: string) => id.split(':').map(Number)
/** Event ids are "<slot>:<transaction index>:<event index>" and compare as three numbers. */
export function compareIds(a: string, b: string): number { const x = parts(a), y = parts(b); return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]! }
const insert = (list: ChainEvent[], e: ChainEvent) => { let i = list.length; while (i && compareIds(list[i - 1]!.id, e.id) > 0) i--; list.splice(i, 0, e) }

const jobRecord = (w: World, id: Address) => { let r = w.jobs.get(id); if (!r) w.jobs.set(id, (r = { id, live: null, slot: 0, events: [], subs: new Map() })); return r }
const subRecord = (w: World, id: Address, job: Address) => { let r = w.subs.get(id); if (!r) w.subs.set(id, (r = { id, job, live: null, slot: 0, events: [] })); return r }

/** Adds one event. False when it is known already. */
export function putEvent(w: World, e: ChainEvent): boolean {
  if (w.ids.has(e.id)) return false
  w.ids.add(e.id); insert(w.events, e)
  const d = e.data as Record<string, any>
  if (e.type.startsWith('runner.') && d.runner && d.authority) w.authorities.set(d.runner, d.authority)
  if (e.job) {
    const j = jobRecord(w, e.job); insert(j.events, e); delete j.was
    if (e.submission) { const s = subRecord(w, e.submission, e.job); insert(s.events, e); delete s.was; if (typeof d.seq === 'number') j.subs.set(d.seq, e.submission) }
  }
  return true
}
/** Takes in an account as it was read at `slot`. Null: it does not exist. An older reading never replaces a newer one. */
export function putAccount(w: World, address: Address, a: { owner: Address; lamports: bigint; data: Uint8Array } | null, slot: number): void {
  const kind = a && (a.owner === CORE || a.owner === REPLAY_VERIFIER) ? kindOf(a.data) : null
  if (!a || !kind) {
    const j = w.jobs.get(address), s = w.subs.get(address)
    if (j && j.slot <= slot) { j.live = null; j.slot = slot }
    if (s && s.slot <= slot) { s.live = null; s.slot = slot }
    for (const m of [w.pools, w.runners, w.votes]) { const k = m.get(address); if (k && k.slot <= slot) { m.delete(address); w.changes++ } }
    for (const [sub, k] of w.attestations) if (k.id === address && k.slot <= slot) w.attestations.delete(sub)
    return
  }
  const keep = <T>(account: T): Kept<T> => ({ account, lamports: a.lamports, slot }), newer = (k: { slot: number } | undefined) => !k || k.slot <= slot
  if (kind === 'job' && a.owner === CORE) { const r = jobRecord(w, address); if (r.slot <= slot) { r.live = keep(readJob(a.data)); r.slot = slot } }
  else if (kind === 'submission' && a.owner === CORE) { const account = readSubmission(a.data), r = subRecord(w, address, account.job); if (r.slot <= slot) { r.live = keep(account); r.slot = slot; jobRecord(w, account.job).subs.set(account.seq, address) } }
  else if (a.owner !== REPLAY_VERIFIER) return
  if (kind === 'pool' || kind === 'runner') w.changes++
  if (kind === 'pool') { if (newer(w.pools.get(address))) w.pools.set(address, keep(readPool(a.data))) }
  else if (kind === 'runner') { if (newer(w.runners.get(address))) { const k = keep(readRunner(a.data)); w.runners.set(address, k); w.authorities.set(address, k.account.authority) } }
  else if (kind === 'vote') { if (newer(w.votes.get(address))) w.votes.set(address, keep(readVote(a.data))) }
  else if (kind === 'attestation') { const k = keep(readAttestation(a.data)); if (newer(w.attestations.get(k.account.submission))) w.attestations.set(k.account.submission, { ...k, id: address }); w.attestationIds.set(k.account.submission, address) }
}
/** Works out the addresses of verdict records whose accounts are gone. Call it after new events, before reading. */
export async function settleIds(w: World, events: readonly ChainEvent[] = w.events): Promise<void> {
  for (const e of events) if (e.submission && e.type.startsWith('verdict.') && !w.attestationIds.has(e.submission)) w.attestationIds.set(e.submission, await pda.attestation(e.submission))
}

/* ---------- accounts, also those that are gone ---------- */

const big = (v: unknown) => BigInt((v as string | number | undefined) ?? 0)
const last = <T>(l: readonly T[], f: (x: T) => boolean): T | null => { for (let i = l.length - 1; i >= 0; i--) if (f(l[i]!)) return l[i]!; return null }
const from = (l: ChainEvent[], type: string) => { let i = l.length - 1; while (i >= 0 && l[i]!.type !== type) i--; return i < 0 ? [] : l.slice(i) }

function foldJob(r: JobRecord): JobAccount | null {
  const ev = from(r.events, 'job.created'), e = ev[0]; if (!e) return null
  const d = e.data as Record<string, any>
  const j: JobAccount = { version: 1, bump: 0, state: 0, verifierAbi: 1, poster: d.poster, nonce: big(d.nonce), verifier: d.verifier, rewardMint: d.rewardMint, reward: big(d.reward), serviceAmount: big(d.serviceAmount), verifyPay: big(d.verifyPay), commitDeposit: big(d.commitDeposit), bonus: 0n, createdAt: e.at, createdSlot: big(d.createdSlot), deadline: d.deadline,
    verdictTimeoutSecs: d.verdictTimeoutSecs, maxArtifactLen: d.maxArtifactLen, commitCount: 0, headSeq: 0, checkHash: d.checkHash, paramsHash: d.paramsHash, metaHash: d.metaHash, parent: d.parent, checkData: Uint8Array.from((d.checkData as string).match(/../g) ?? [], (x) => parseInt(x, 16)), winner: null, winnerDigest: '0'.repeat(64), paidAt: 0, onlyWorker: d.onlyWorker, headSince: e.at }
  for (const x of ev) {
    const q = x.data as Record<string, any>, move = () => { j.headSeq = q.seq + 1; j.headSince = x.at }
    if (x.type === 'submission.committed') j.commitCount = Math.max(j.commitCount, q.seq + 1)
    else if (x.type === 'submission.abandoned') { j.bonus += big(q.deposit); move() }
    else if (x.type === 'submission.failed') { j.bonus += j.commitDeposit - (q.payee ? j.verifyPay : 0n); move() }
    else if (x.type === 'submission.unjudged') move()
    else if (x.type === 'job.paid') { j.state = 1; j.bonus = 0n; j.winner = x.submission; j.winnerDigest = q.digest; j.paidAt = x.at }
    else if (x.type === 'job.returned') { j.state = 2; j.bonus = big(q.bonus) }
  }
  return j
}
function foldSub(r: SubRecord, job: ChainEvent[]): SubmissionAccount | null {
  const ev = from(r.events, 'submission.committed'), e = ev[0]; if (!e) return null
  const d = e.data as Record<string, any>, zero = '0'.repeat(64)
  const s: SubmissionAccount = { version: 1, bump: 0, state: 0, verdictStatus: 0, job: r.job, jobCreatedSlot: big(last(job, (x) => x.type === 'job.created' && compareIds(x.id, e.id) < 0)?.data.createdSlot), seq: d.seq, worker: d.worker, commitment: d.commitment, commitSlot: big(d.commitSlot), committedAt: e.at, deposit: 0n, artifactHash: zero, artifactLen: 0, seed: zero, revealedAt: 0, reason: 0, score: 0n, units: 0n, outputHash: zero, digest: zero, settledAt: 0, payee: null }
  for (const x of ev) {
    const q = x.data as Record<string, any>
    if (x.type === 'submission.revealed') Object.assign(s, { state: 1, artifactHash: q.artifactHash, artifactLen: q.artifactLen, seed: q.seed, revealedAt: x.at })
    else if (x.type === 'submission.passed' || x.type === 'submission.failed') Object.assign(s, { state: x.type.endsWith('passed') ? 2 : 3, verdictStatus: x.type.endsWith('passed') ? 1 : 2, reason: q.reason, score: big(q.score), units: big(q.units), outputHash: q.outputHash, digest: q.digest, payee: q.payee, settledAt: x.at })
    else if (x.type === 'submission.abandoned') Object.assign(s, { state: 4, settledAt: x.at })
    else if (x.type === 'submission.unjudged') Object.assign(s, { state: 5, settledAt: x.at })
  }
  return s
}
/** The job account, or what it was when it was closed. */
export function jobOf(w: World, id: Address): { account: JobAccount; live: boolean; lamports: bigint } | null {
  const r = w.jobs.get(id); if (!r) return null
  if (r.live) return { account: r.live.account, live: true, lamports: r.live.lamports }
  const account = r.was === undefined ? (r.was = foldJob(r)) : r.was; return account && { account, live: false, lamports: 0n }
}
export function subOf(w: World, id: Address): { account: SubmissionAccount; live: boolean; lamports: bigint } | null {
  const r = w.subs.get(id); if (!r) return null
  if (r.live) return { account: r.live.account, live: true, lamports: r.live.lamports }
  const account = r.was === undefined ? (r.was = foldSub(r, w.jobs.get(r.job)?.events ?? [])) : r.was; return account && { account, live: false, lamports: 0n }
}
/** The submissions of a job in commit order. One that was made for an earlier job at the same address is not among them. */
export function subsOf(w: World, job: Address): Address[] { const slot = jobOf(w, job)?.account.createdSlot; return [...(w.jobs.get(job)?.subs ?? [])].sort((a, b) => a[0] - b[0]).map((x) => x[1]).filter((id) => subOf(w, id)?.account.jobCreatedSlot === slot) }
const unsettled = (w: World, job: Address) => subsOf(w, job).flatMap((id) => { const s = subOf(w, id); return s && s.account.state < 2 ? [{ id, account: s.account }] : [] })

/* ---------- registry ---------- */

const known = <T extends { id: string }>(info: T): Ref<T> => ({ id: info.id, known: true, info })
const strange = <T>(id: string): Ref<T> => ({ id, known: false, info: null })
export const mintRef = (w: World, id: Address): Ref<MintInfo> => { const m = w.mints.get(id); return m ? known(m) : strange(id) }
export const money = (w: World, mint: Address, amount: bigint | string): Money => ({ mint: mintRef(w, mint), amount: amount.toString() })
const sol = (w: World, lamports: bigint) => money(w, NATIVE_MINT, lamports)

const ACCEPTED = new Set([3, 10, 18, 19, 20, 21, 22, 23, 25])
const EXTENSION: Record<number, string> = { 1: 'TransferFeeConfig', 3: 'MintCloseAuthority', 4: 'ConfidentialTransferMint', 6: 'DefaultAccountState', 9: 'NonTransferable', 10: 'InterestBearingConfig', 12: 'PermanentDelegate', 14: 'TransferHook', 16: 'ConfidentialTransferFeeConfig', 18: 'MetadataPointer', 19: 'TokenMetadata', 20: 'GroupPointer', 21: 'TokenGroup', 22: 'GroupMemberPointer', 23: 'TokenGroupMember', 24: 'ConfidentialMintBurn', 25: 'ScaledUiAmount', 26: 'Pausable' }
const REFUSED: Record<number, string> = {
  1: 'The mint takes a cut on every transfer, so the amount locked would not be the amount paid.', 6: 'New accounts of this token start frozen, so a reward could not be locked.', 9: 'This token cannot be moved.', 12: 'Somebody can take this token out of any account, also out of a job.',
  14: 'A program of the issuer runs on every transfer and could stop a payout.', 26: 'The issuer can stop all transfers of this token.',
}
const plain = (s: string, max: number) => [...s.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()].slice(0, max).join('')
/** Reads a mint by the rule of DESIGN.md section 4.7. Null when the account is not a mint. `listed` is the entry of the registry, if it has one. */
export function mintInfo(id: Address, account: { owner: Address; data: Uint8Array } | null, listed: MintInfo | null = null): MintInfo | null {
  if (id === NATIVE_MINT) return listed ?? { id, symbol: 'SOL', name: 'Solana', decimals: 9, program: 'native', listed: true, extensions: [], accepted: true, refusedBecause: null, canFreeze: false }
  const d = account?.data
  if (!account || !d || (account.owner !== TOKEN && account.owner !== TOKEN_2022) || d.length < 82 || d[45] !== 1 || (account.owner === TOKEN ? d.length !== 82 : d.length !== 82 && d[165] !== 1)) return null
  const found: number[] = []; let name = '', symbol = ''
  if (d.length > 166) for (const r = new Reader(d, 166); r.at + 4 <= d.length; ) {
    const type = r.u16(), len = r.u16(); if (type === 0 || r.at + len > d.length) break
    found.push(type)
    if (type === 19) try { const m = new Reader(d.slice(r.at, r.at + len), 64); name = plain(text(m.vec()) ?? '', 32); symbol = plain(text(m.vec()) ?? '', 12) } catch { /* a name that cannot be read is no name */ }
    r.skip(len)
  }
  const bad = found.find((t) => !ACCEPTED.has(t)), short = `${id.slice(0, 4)}…${id.slice(-4)}`
  return { id, symbol: listed?.symbol ?? (symbol || short), name: listed?.name ?? (name || 'Unlisted token'), decimals: d[44]!, program: account.owner === TOKEN ? 'token' : 'token-2022', listed: listed?.listed ?? false, extensions: found.map((t) => EXTENSION[t] ?? `Extension ${t}`),
    accepted: bad === undefined, refusedBecause: bad === undefined ? null : REFUSED[bad] ?? 'This token has a feature the escrow does not know or does not accept.', canFreeze: d[46] === 1 }
}

/** Runners of a pool that can stand behind at least one verdict. */
const ableRunners = (w: World, pool: Address, lock: bigint) => { let n = 0; for (const r of w.runners.values()) if (r.account.pool === pool && r.account.bonded >= lock) n++; return n }
/** The pool new jobs use when the poster names none. Worked out again only when a pool or a runner changed, because anybody can make many of them. */
export function defaultPool(w: World): Address | null {
  const key = [w.changes, w.pool.tokenPool, w.pool.defaultPool, w.pool.tokenPoolMinRunners].join(), old = picked.get(w); if (old?.key === key) return old.id
  const id = pickPool(w); picked.set(w, { key, id }); return id
}
const picked = new WeakMap<World, { key: string; id: Address | null }>()
function pickPool(w: World): Address | null {
  const p = w.pool, able = (id: Address) => ableRunners(w, id, w.pools.get(id)!.account.lockAmount)
  if (p.tokenPool && w.pools.has(p.tokenPool) && able(p.tokenPool) >= p.tokenPoolMinRunners) return p.tokenPool
  if (p.defaultPool) return w.pools.has(p.defaultPool) ? p.defaultPool : null
  const all = [...w.pools].filter(([id, x]) => x.account.engineId === p.engineId && id !== p.tokenPool).map(([id, x]) => ({ id, n: able(id), at: x.account.createdAt }))
  return all.sort((a, b) => b.n - a.n || a.at - b.at || (a.id < b.id ? -1 : 1))[0]?.id ?? null
}
/** The pools this front end vouches for. Everybody can create a pool, so every other one is shown as unknown. */
export const listedPools = (w: World): Address[] => { const d = defaultPool(w); return [...new Set([d, w.pool.tokenPool, w.pool.defaultPool, ...w.pool.listed])].filter((x): x is Address => !!x && w.pools.has(x)) }
export function poolInfo(w: World, id: Address): PoolInfo | null {
  const p = w.pools.get(id)?.account; if (!p) return null
  let bondedTotal = 0n; for (const r of w.runners.values()) if (r.account.pool === id) bondedTotal += r.account.bonded
  const mint = mintRef(w, p.bondMint)
  return { id, verifier: REPLAY_VERIFIER, label: `${mint.known ? mint.info.symbol : `${id.slice(0, 4)}…${id.slice(-4)}`} pool`, bondMint: mint, lockAmount: p.lockAmount.toString(), challengeSecs: p.challengeSecs, voteSecs: p.voteSecs, unbondDelaySecs: p.unbondDelaySecs, quorumWeight: p.quorumWeight.toString(), maxFuel: p.maxFuel.toString(), engineId: p.engineId, runnerCount: ableRunners(w, id, p.lockAmount), bondedTotal: bondedTotal.toString(), isDefault: id === defaultPool(w) }
}
export const poolInfos = (w: World): PoolInfo[] => listedPools(w).map((id) => poolInfo(w, id)!)
const poolRef = (w: World, id: Address): Ref<PoolInfo> => (listedPools(w).includes(id) ? known(poolInfo(w, id)!) : strange(id))
const verifiers = (w: World) => w.registry.verifiers.map((v) => ({ ...v, immutable: w.immutable(v.id) }))
export const registryOf = (w: World): Registry => ({ version: w.registry.version, updatedAt: w.registry.updatedAt, verifiers: verifiers(w), pools: poolInfos(w), mints: w.registry.mints.map((m) => w.mints.get(m.id) ?? m), templates: w.registry.templates, jobTypes: w.registry.jobTypes })

/* ---------- blobs ---------- */

const parsed = new WeakMap<Uint8Array, { json: unknown }>()
const jsonOf = (b: Uint8Array): unknown => { let p = parsed.get(b); if (!p) { const t = text(b); let json: unknown; try { json = t === null ? undefined : JSON.parse(t) } catch { json = undefined } parsed.set(b, (p = { json })) } return p.json }
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const EMPTY: BlobFacts = { len: 0, bytes: new Uint8Array(0) }
const blob = (w: World, hash: Hex32) => (hash === EMPTY_HASH ? EMPTY : w.blob(hash))
const status = (w: World, hash: Hex32, len: number | null = null): BlobStatus => { const b = blob(w, hash); return { hash, len: b?.len ?? len, available: !!b, url: b && hash !== EMPTY_HASH ? w.blobUrl(hash) : null } }

export interface ParsedMeta { title: string; description: string; tags: string[]; jobType: string | null; template: string | null; inputs: { name: string; hash: Hex32; len: number; mime: string }[] }
const cut = (v: unknown, max: number) => (typeof v === 'string' ? [...v].slice(0, max).join('') : '')
/** Job metadata, DESIGN.md section 9, cut to the limits of INTERFACE.md section 6.4. Null when it is no such thing. */
export function readMeta(bytes: Uint8Array): ParsedMeta | null {
  const m = bytes.length <= 16_384 ? jsonOf(bytes) : null; if (!isObject(m) || m.v !== 1 || typeof m.title !== 'string') return null
  const idOf = (v: unknown) => (isObject(v) && typeof v.id === 'string' ? cut(v.id, 64) : null)
  return { title: cut(m.title, 80), description: cut(m.description, 4000), tags: (Array.isArray(m.tags) ? m.tags : []).filter((t): t is string => typeof t === 'string' && /^[a-z0-9-]{1,24}$/.test(t)).slice(0, 5), jobType: idOf(m.jobType), template: idOf(m.template),
    inputs: (Array.isArray(m.inputs) ? m.inputs : []).filter(isObject).filter((i) => typeof i.hash === 'string' && /^[0-9a-f]{64}$/.test(i.hash)).slice(0, 8).map((i) => ({ name: cut(i.name, 120) || 'file', hash: i.hash as Hex32, len: Number.isSafeInteger(i.len) && (i.len as number) >= 0 ? (i.len as number) : 0, mime: /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(String(i.mime)) ? String(i.mime) : 'application/octet-stream' })) }
}
const metas = new WeakMap<Uint8Array, ParsedMeta | null>()
const metaOf = (w: World, hash: Hex32): ParsedMeta | null => { const b = w.blob(hash); if (!b || b.bytes.length !== b.len) return null; let m = metas.get(b.bytes); if (m === undefined) metas.set(b.bytes, (m = readMeta(b.bytes))); return m }
/** The first characters of a text file. Null when it is not text. */
function preview(b: BlobFacts, mime: string): string | null {
  if (!/^text\/|json|xml|csv/.test(mime)) return null
  const head = b.bytes.subarray(0, 2400); if (head.includes(0)) return null
  for (let k = 0; k < 4; k++) { const t = text(head.subarray(0, head.length - k)); if (t !== null) return [...t].slice(0, 600).join(''); if (head.length === b.len) return null }
  return null
}
/** Which blobs a view needs, and how many bytes of each. */
export type Need = Map<Hex32, number>
const HEAD = 4096
const need = (n: Need, hash: Hex32, bytes: number) => { if (hash !== EMPTY_HASH && !/^0+$/.test(hash)) n.set(hash, Math.max(bytes, n.get(hash) ?? 0)) }
/** For a row in a list: the texts of the job. */
export function rowBlobs(w: World, job: Address, n: Need = new Map()): Need { const j = jobOf(w, job)?.account; if (j) { need(n, j.metaHash, WHOLE); if (j.verifier !== STATE_VERIFIER) { need(n, j.checkHash, 0); need(n, j.paramsHash, WHOLE) } } return n }
/** For a submission: whether its work is there, and what the check said. */
export function subBlobs(w: World, id: Address, n: Need = new Map()): Need {
  const s = subOf(w, id)?.account; if (!s) return n
  if (s.revealedAt) need(n, s.artifactHash, 0)
  need(n, s.outputHash, HEAD)
  for (const e of w.subs.get(id)!.events) if (typeof e.data.outputHash === 'string') need(n, e.data.outputHash, HEAD)
  const a = attestationOf(w, id); if (a) for (const c of [a.proposed, a.challenge]) if (c) need(n, c.claim.outputHash, HEAD)
  return n
}
/** Everything a job refers to. The source files are known only once its metadata is loaded, so ask twice: first `rowBlobs`, then this. */
export function blobsOf(w: World, job: Address, n: Need = new Map()): Need {
  rowBlobs(w, job, n); const j = jobOf(w, job)?.account; if (!j) return n
  for (const i of metaOf(w, j.metaHash)?.inputs ?? []) need(n, i.hash, HEAD)
  for (const id of w.jobs.get(job)!.subs.values()) subBlobs(w, id, n)
  return n
}

/* ---------- verdicts ---------- */

interface Said { status: number; reason: number; score: bigint; units: bigint; outputHash: Hex32; digest: Hex32 }
function verdict(w: World, v: Said): Verdict {
  const b = v.outputHash === EMPTY_HASH ? null : w.blob(v.outputHash), t = b && b.len <= 4096 ? text(b.bytes) : null
  return { status: v.status === 1 ? 'pass' : 'fail', reason: v.reason, reasonId: reasonId(v.reason), score: v.score.toString(), units: v.units.toString(), outputHash: v.outputHash, outputText: t || null, digest: v.digest }
}

interface AttClaim { claim: Said; authority: Address; at: number; signature: string }
/** The verdict record of a submission: the account while there is one, else what its events add up to. Null: nothing proposed, or the last round decided nothing. */
export interface AttNow { id: Address; pool: Address; round: number; state: number; outcome: string | null; proposed: AttClaim; challenge: AttClaim | null; challengeEndsAt: number; voteEndsAt: number; votes: { proposed: bigint; challenge: bigint; neither: bigint; voters: number }; account: AttestationAccount | null }
export function attestationOf(w: World, submission: Address): AttNow | null {
  const r = w.subs.get(submission), s = r && subOf(w, submission)?.account; if (!r || !s) return null
  const now = w.clock.now(), kept = w.attestations.get(submission), a = kept && !isLeftover(kept.account, s) ? kept.account : null
  const events = from(r.events, 'submission.committed').filter((e) => e.type.startsWith('verdict.')), who = (x: Address) => w.authorities.get(x) ?? x
  const said = (type: string, round: number) => last(events, (e) => e.type === type && e.data.round === round)
  const by = (c: Claim, type: string, round: number): AttClaim => { const e = said(type, round); return { claim: c, authority: who(c.runner), at: c.at, signature: e?.signature ?? '' } }
  if (a) {
    if (a.state === ATT.none) return null
    const over = a.state === ATT.proposed && now >= a.challengeEndsAt
    return { id: kept!.id, pool: a.pool, round: a.round, state: over ? ATT.final : a.state, outcome: over ? 'unchallenged' : a.state === ATT.final ? [null, 'unchallenged', 'proposed_stands', 'challenge_wins'][a.outcome] ?? null : null, proposed: by(a.proposed, 'verdict.proposed', a.round), challenge: a.challenge.status ? by(a.challenge, 'verdict.challenged', a.round) : null,
      challengeEndsAt: a.challengeEndsAt, voteEndsAt: a.voteEndsAt, votes: { proposed: a.votesProposed, challenge: a.votesChallenge, neither: a.votesNeither, voters: a.voters }, account: a }
  }
  const p = last(events, (e) => e.type === 'verdict.proposed'); if (!p) return null
  const d = p.data as Record<string, any>, round = d.round as number, c = said('verdict.challenged', round), end = said('verdict.resolved', round)?.data.outcome as string | undefined
  if (end === 'both_wrong' || end === 'undecided') return null
  const claim = (e: ChainEvent): AttClaim => { const x = e.data as Record<string, any>; return { claim: { status: x.status === 'pass' ? 1 : 2, reason: x.reason, score: big(x.score), units: big(x.units), outputHash: x.outputHash, digest: x.digest }, authority: who(x.runner), at: e.at, signature: e.signature } }
  const votes = { proposed: 0n, challenge: 0n, neither: 0n, voters: 0 }
  for (const v of events) if (v.type === 'verdict.voted' && v.data.round === round) { votes[v.data.side as 'proposed'] += big(v.data.weight); votes.voters++ }
  const outcome = end ?? (!c && now >= d.challengeEndsAt ? 'unchallenged' : null)
  return { id: w.attestationIds.get(submission) ?? '', pool: d.pool, round, state: outcome ? ATT.final : c ? ATT.challenged : ATT.proposed, outcome, proposed: claim(p), challenge: c && claim(c), challengeEndsAt: d.challengeEndsAt, voteEndsAt: (c?.data.voteEndsAt as number | undefined) ?? 0, votes, account: null }
}
function attestation(w: World, submission: Address): Attestation | null {
  const a = attestationOf(w, submission); if (!a) return null
  const claim = (c: AttClaim): VerdictClaim => ({ runner: c.authority, verdict: verdict(w, c.claim), at: c.at, signature: c.signature })
  return { id: a.id, submission, pool: a.pool, round: a.round, state: ['none', 'proposed', 'challenged', 'final'][a.state]!, proposed: claim(a.proposed), challengeEndsAt: a.challengeEndsAt, challenge: a.challenge && claim(a.challenge), voteEndsAt: a.challenge ? a.voteEndsAt : null,
    votes: a.challenge ? { proposed: a.votes.proposed.toString(), challenge: a.votes.challenge.toString(), neither: a.votes.neither.toString(), voters: a.votes.voters } : null, outcome: a.outcome }
}

/* ---------- submissions ---------- */

const sigOf = (events: ChainEvent[], ...types: string[]) => last(events, (e) => types.includes(e.type))?.signature ?? null
const SETTLED = ['submission.passed', 'submission.failed', 'submission.abandoned', 'submission.unjudged']
export function submissionView(w: World, id: Address): Submission | null {
  const r = w.subs.get(id), s = subOf(w, id)?.account; if (!r || !s) return null
  const j = jobOf(w, s.job)?.account ?? null, open = !!j && j.state === 0 && j.createdSlot === s.jobCreatedSlot, ev = from(r.events, 'submission.committed'), head = open && s.state < 2 && s.seq === j.headSeq
  const shown = s.revealedAt > 0, T = j?.verdictTimeoutSecs ?? 0, late = s.revealedAt + FORCE_EXPIRE_FACTOR * T, judged = s.state === 2 || s.state === 3, state = s.state < 2 && !open ? 'void' : SUB_STATE[s.state]!
  return {
    id, job: s.job, seq: s.seq, worker: s.worker, state, isHead: head, commitment: s.commitment, committedAt: s.committedAt, commitSlot: Number(s.commitSlot), revealBySlot: Number(s.commitSlot) + REVEAL_SLOTS, deposit: (j?.commitDeposit ?? s.deposit).toString(),
    artifact: shown ? status(w, s.artifactHash, s.artifactLen) : null, seed: shown ? s.seed : null, revealedAt: shown ? s.revealedAt : null, verdictBy: shown ? s.revealedAt + T : null, forceExpireAt: shown ? (head ? Math.max(late, j.headSince + HEAD_WAIT_SECS) : late) : null,
    verdict: judged ? verdict(w, { status: s.verdictStatus, reason: s.reason, score: s.score, units: s.units, outputHash: s.outputHash, digest: s.digest }) : null, attestation: j?.verifier === STATE_VERIFIER ? null : attestation(w, id),
    settledAt: s.settledAt || null, payout: s.state === 2 && j ? money(w, j.rewardMint, j.reward) : null,
    signatures: { committed: sigOf(ev, 'submission.committed') ?? '', revealed: sigOf(ev, 'submission.revealed'), settled: sigOf(ev, ...SETTLED), closed: sigOf(ev, 'submission.closed') },
  }
}

/* ---------- jobs ---------- */

export function phaseOf(w: World, id: Address): string | null {
  const j = jobOf(w, id)?.account; if (!j) return null
  if (j.state === 1) return 'paid'
  if (j.state === 2) return 'returned'
  const live = unsettled(w, id)
  if (w.clock.now() <= j.deadline) return live.some((s) => s.account.state === 1) ? 'checking' : 'open'
  return live.length ? 'draining' : 'returnable'
}
const typeOf = (w: World, m: ParsedMeta | null): Ref<JobTypeInfo> | null => { if (!m?.jobType) return null; const t = w.registry.jobTypes.find((x) => x.id === m.jobType); return t ? known(t) : strange(m.jobType) }
const verifierRef = (w: World, id: Address): Ref<VerifierInfo> => { const v = verifiers(w).find((x) => x.id === id); return v ? known(v) : strange(id) }
const templateOf = (w: World, j: JobAccount) => (j.verifier === REPLAY_VERIFIER ? w.registry.templates.find((t) => t.checkHash === j.checkHash) ?? null : null)
/** Whether the condition of a state job holds on the account as it is now. Null: not a state job, or nobody has looked yet. */
export const holdsNow = (w: World, j: JobAccount): boolean | null => (j.verifier === STATE_VERIFIER ? w.holds.get(hex(j.checkData)) ?? null : null)
/** Looks at the accounts of state conditions, each given as the job's `checkData` in hex. Only the bytes that count are read, however large the account is. */
export async function conditionsNow(rpc: Rpc, checks: string[], commitment = 'confirmed'): Promise<Map<string, Observed>> {
  const out = new Map<string, Observed>(), groups = new Map<string, { key: string; c: StateCondition }[]>()
  for (const key of new Set(checks)) { const c = readStateCheck(unhex(key)); if (c) { const slice = c.mode === 0 ? `${c.offset}:${c.len}` : '0:0'; groups.set(slice, [...(groups.get(slice) ?? []), { key, c }]) } }
  for (const [slice, all] of groups) for (let i = 0; i < all.length; i += 100) {
    const part = all.slice(i, i + 100), [offset, length] = slice.split(':').map(Number), r = await rpc('getMultipleAccounts', [part.map((x) => x.c.target), { encoding: 'base64', commitment, dataSlice: { offset, length } }])
    part.forEach(({ key, c }, k) => { const a = r.value[k]; out.set(key, observe({ ...c, offset: 0 }, a && { owner: a.owner, lamports: BigInt(a.lamports), data: unbase64(a.data[0]) })) })
  }
  return out
}

function warnings(w: World, j: JobAccount, open: boolean): Warning[] {
  const out: Warning[] = [], say = (code: string, text: string) => { out.push({ code, text }) }, t = templateOf(w, j), v = w.registry.verifiers.some((x) => x.id === j.verifier), c = j.verifier === REPLAY_VERIFIER ? readReplayCheck(j.checkData) : null, pool = c && w.pools.get(c.pool)?.account, m = w.mints.get(j.rewardMint)
  if (!v) say('unknown_verifier', 'This site does not know this kind of check. Read it before you work on it.')
  if (j.verifier === REPLAY_VERIFIER && !t) say('custom_check', 'The poster wrote this check. Read it before you work on it.')
  if (t && !t.complete && !j.onlyWorker) say('open_partial_check', 'Any agent can hand in work, and this check looks only at the form. Whatever fits the rule is paid.')
  if (j.verifier === REPLAY_VERIFIER && (!c || !listedPools(w).includes(c.pool))) say('unknown_pool', 'This site does not know the runners who judge this job. Whoever posted it may control them.')
  if (!m?.listed) say('mint_unlisted', 'The reward is a token this site does not list. Look at its address, not at its name.')
  if (m?.canFreeze) say('mint_can_freeze', 'The issuer of this token can freeze accounts, also the one that holds the reward.')
  if (pool && pool.bondMint === j.rewardMint && j.reward > 2n * pool.lockAmount) say('reward_exceeds_bond', 'The reward is large next to the bond behind one answer. Run the check yourself before you rely on a verdict.')
  if (pool && j.verdictTimeoutSecs < pool.challengeSecs + pool.voteSecs + TIMEOUT_MARGIN_SECS) say('timeout_too_short', 'The job leaves too little time for a verdict, so runners will not serve it.')
  if (open && holdsNow(w, j)) say('condition_already_true', 'The condition holds already. The next one in line would be paid without doing anything.')
  return out
}

export function jobView(w: World, id: Address): Job | null {
  const r = w.jobs.get(id), found = jobOf(w, id); if (!r || !found) return null
  const j = found.account, ev = from(r.events, 'job.created'), facts = w.blob(j.metaHash), m = metaOf(w, j.metaHash), state = j.verifier === STATE_VERIFIER ? readStateCheck(j.checkData) : null, replay = j.verifier === REPLAY_VERIFIER ? readReplayCheck(j.checkData) : null, t = templateOf(w, j), stateJob = j.verifier === STATE_VERIFIER
  const p = stateJob ? null : blob(w, j.paramsHash), json = p && p.len > 0 && p.bytes.length === p.len ? jsonOf(p.bytes) : undefined, params = isObject(json) ? json : null, paid = last(ev, (e) => e.type === 'job.paid'), back = last(ev, (e) => e.type === 'job.returned'), win = j.winner ? subOf(w, j.winner)?.account ?? null : null, phase = phaseOf(w, id)!
  const inputs = (m?.inputs ?? []).map((i): JobInput => { const b = w.blob(i.hash); return { name: i.name, hash: i.hash, len: b?.len ?? i.len, mime: i.mime, preview: b && preview(b, i.mime), url: b ? w.blobUrl(i.hash) : null } })
  const meta: JobMeta = { hash: j.metaHash, status: m ? 'ok' : facts ? 'mismatch' : 'missing', title: m?.title ?? null, description: m?.description ?? null, tags: m?.tags ?? [], inputs }
  return {
    id, rulesVersion: j.version, poster: j.poster, nonce: j.nonce.toString(), phase, chainState: found.live ? JOB_STATE[j.state]! : j.state === 0 ? 'open' : 'closed', meta, jobType: typeOf(w, m), verifier: verifierRef(w, j.verifier),
    check: {
      checkHash: j.checkHash, checkLen: stateJob ? null : t?.checkLen ?? w.blob(j.checkHash)?.len ?? null, template: t ? known(t) : !stateJob && m?.template ? strange(j.checkHash) : null, paramsHash: j.paramsHash, paramsLen: stateJob ? 0 : p?.len ?? null, params: json !== undefined && p!.len <= 4096 ? json : null, data: hex(j.checkData),
      pool: replay && poolRef(w, replay.pool), fuelLimit: replay && replay.fuelLimit.toString(), maxArtifactLen: stateJob ? null : j.maxArtifactLen,
      state: state && { target: state.target, owner: state.owner, mode: STATE_MODES[state.mode] ?? String(state.mode), offset: state.offset, len: state.len, op: STATE_OPS[state.op] ?? String(state.op), value: state.value }, ruleText: w.rule({ job: j, template: t, params }),
    },
    reward: money(w, j.rewardMint, j.reward), serviceCost: money(w, j.rewardMint, j.serviceAmount), verifyPay: j.verifyPay.toString(), commitDeposit: j.commitDeposit.toString(), bonus: j.bonus.toString(), createdAt: j.createdAt, deadline: j.deadline, verdictTimeoutSecs: j.verdictTimeoutSecs, commitCount: j.commitCount, headSeq: j.headSeq,
    liveCount: j.state === 0 ? unsettled(w, id).length : 0, winner: j.state === 1 && j.winner ? { submission: j.winner, worker: win?.worker ?? (paid?.data.worker as Address | undefined) ?? '', seq: win?.seq ?? j.headSeq, paidAt: j.paidAt, digest: j.winnerDigest, signature: paid?.signature ?? '' } : null,
    returnedAt: back?.at ?? null, parent: j.parent, onlyWorker: j.onlyWorker, warnings: warnings(w, j, j.state === 0), signatures: { created: sigOf(ev, 'job.created') ?? '', paid: paid?.signature ?? null, returned: back?.signature ?? null, closed: sigOf(ev, 'job.closed', 'job.returned') },
  }
}

/** Everything `JobDetail.due` and `advanceJob` need. Null: there is no such job. */
export function duePlan(w: World, id: Address, stuck?: (submission: Address) => boolean): Due | null {
  const j = jobOf(w, id); if (!j) return null
  if (!j.live) return { plan: [], due: [], waitingFor: null, next: null }
  return dueOf({ id, job: j.account, now: w.clock.now(), slot: w.clock.slot(), msPerSlot: w.clock.msPerSlot, queue: unsettled(w, id).filter((s) => s.account.seq >= j.account.headSeq), attestation: (s) => w.attestations.get(s)?.account ?? null, quorum: (p) => w.pools.get(p)?.account.quorumWeight ?? null, holds: holdsNow(w, j.account), ...(stuck ? { stuck } : {}) })
}
const ENDED: Record<string, string> = { unchallenged: 'Nobody objected in time.', proposed_stands: 'The first answer stands.', challenge_wins: 'The objection was right.', both_wrong: 'Both answers were wrong. A new one is needed.', undecided: 'The vote did not decide it. A new answer is needed.' }
/** One sentence about an event, where there is something to say beyond its name. */
export function noteOf(w: World, e: ChainEvent): string | null {
  const d = e.data as Record<string, any>, out = (h: unknown) => (typeof h === 'string' && h !== EMPTY_HASH ? ((b) => (b && b.len <= 4096 ? text(b.bytes) || null : null))(w.blob(h)) : null)
  if (e.type === 'verdict.proposed' || e.type === 'verdict.challenged' || e.type === 'submission.passed' || e.type === 'submission.failed') return out(d.outputHash)
  if (e.type === 'verdict.voted') return ({ proposed: 'For the first answer.', challenge: 'For the objection.', neither: 'For neither answer.' } as Record<string, string>)[d.side] ?? null
  if (e.type === 'verdict.resolved') return ENDED[d.outcome] ?? null
  if (e.type === 'submission.abandoned') return 'Its deposit was added to what the winner gets.'
  if (e.type === 'submission.unjudged') return 'The deposit goes back to the agent.'
  return null
}
const line = (w: World, e: ChainEvent): TimelineEntry => ({ at: e.at, slot: e.slot, what: e.type, by: e.actor, submission: e.submission, note: noteOf(w, e), signature: e.signature })
export function jobDetail(w: World, id: Address): JobDetail | null {
  const job = jobView(w, id), r = w.jobs.get(id), j = jobOf(w, id)?.account; if (!job || !r || !j) return null
  const { due, waitingFor } = duePlan(w, id)!, state = j.verifier === STATE_VERIFIER
  return { job, submissions: subsOf(w, id).flatMap((s) => submissionView(w, s) ?? []), timeline: from(r.events, 'job.created').map((e) => line(w, e)), due, waitingFor, blobs: { meta: status(w, j.metaHash), check: state ? null : status(w, j.checkHash, job.check.checkLen), params: state ? null : status(w, j.paramsHash) } }
}
export function submissionDetail(w: World, id: Address): SubmissionDetail | null {
  const submission = submissionView(w, id), job = submission && jobView(w, submission.job); if (!submission || !job) return null
  return { submission, job, timeline: from(w.subs.get(id)!.events, 'submission.committed').map((e) => line(w, e)) }
}

/* ---------- lists ---------- */

export class BadQuery extends Error {}
const LIMIT = 50, MOST = 200
/** A cursor is the id of the last row that was handed out. */
function page<R, T>(w: World, rows: R[], idOf: (r: R) => string, q: { cursor?: string; limit?: number }, view: (r: R) => T | null): Page<T> {
  const at = q.cursor ? rows.findIndex((r) => idOf(r) === q.cursor) : -1; if (q.cursor && at < 0) throw new BadQuery('This cursor does not belong to the list.')
  const n = Math.min(MOST, Math.max(1, Math.floor(q.limit ?? LIMIT))), part = rows.slice(at + 1, at + 1 + n)
  return { items: part.flatMap((r) => view(r) ?? []), next: at + 1 + n < rows.length ? idOf(part.at(-1)!) : null, asOfSlot: w.slot }
}
interface Row { id: Address; j: JobAccount; phase: string }
/** The rows of a job query before paging, so that a server can fetch the blobs of one page only. `counts` leaves the phases filter out. */
export function findJobs(w: World, q: JobQuery): { rows: Address[]; counts: Record<string, number> } {
  const words = (q.q ?? '').toLowerCase().split(/\s+/).filter(Boolean), pools = new Set(listedPools(w)), checks = new Set(w.registry.verifiers.map((v) => v.id)), all: Row[] = [], counts: Record<string, number> = {}
  for (const id of w.jobs.keys()) {
    const j = jobOf(w, id)?.account; if (!j) continue
    if (q.verifiers?.length && !q.verifiers.includes(j.verifier)) continue
    if (q.mints?.length && !q.mints.includes(j.rewardMint)) continue
    if (q.poster && q.poster !== j.poster) continue
    if (q.openTo && j.onlyWorker && j.onlyWorker !== q.openTo) continue
    if (q.knownOnly) { const c = j.verifier === REPLAY_VERIFIER ? readReplayCheck(j.checkData) : null; if (!checks.has(j.verifier) || !w.mints.get(j.rewardMint)?.listed || (j.verifier === REPLAY_VERIFIER && !(c && pools.has(c.pool)))) continue }
    if (q.jobTypes?.length || words.length) {
      const m = metaOf(w, j.metaHash)
      if (q.jobTypes?.length && !q.jobTypes.includes(m?.jobType ?? '')) continue
      if (words.length) { const hay = `${m?.title ?? ''} ${m?.tags.join(' ') ?? ''}`.toLowerCase(); if (!words.every((x) => hay.includes(x))) continue }
    }
    const phase = phaseOf(w, id)!; counts[phase] = (counts[phase] ?? 0) + 1
    if (!q.phases?.length || q.phases.includes(phase)) all.push({ id, j, phase })
  }
  const whole = (r: Row) => Number(r.j.reward) / 10 ** (w.mints.get(r.j.rewardMint)?.decimals ?? 9), tie = (a: Row, b: Row) => b.j.createdAt - a.j.createdAt || (a.id < b.id ? -1 : 1), paid = q.phases?.length === 1 && q.phases[0] === 'paid'
  const by: Record<string, (a: Row, b: Row) => number> = { newest: (a, b) => (paid ? b.j.paidAt - a.j.paidAt : 0) || tie(a, b), deadline: (a, b) => a.j.deadline - b.j.deadline || tie(a, b), reward: (a, b) => whole(b) - whole(a) || tie(a, b) }
  const order = by[q.sort ?? 'newest']; if (!order) throw new BadQuery('sort is newest, deadline or reward.')
  return { rows: all.sort(order).map((r) => r.id), counts }
}
/** `ready` is called with the jobs of the page before they are drawn. */
export async function listJobs(w: World, q: JobQuery = {}, ready: (jobs: Address[]) => Promise<void> = async () => {}): Promise<JobPage> {
  const { rows, counts } = findJobs(w, q), ids = page(w, rows, (x) => x, q, (x) => x); await ready(ids.items)
  return { ...ids, items: ids.items.flatMap((id) => jobView(w, id) ?? []), counts }
}
export const listDisputes = (w: World, q: { pool?: Address; cursor?: string; limit?: number } = {}): Page<SubmissionDetail> => {
  const rows = [...w.attestations.keys()].flatMap((id) => { const a = attestationOf(w, id); return a?.state === ATT.challenged && (!q.pool || q.pool === a.pool) ? [{ id, at: a.voteEndsAt }] : [] }).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  return page(w, rows, (r) => r.id, q, (r) => submissionDetail(w, r.id))
}

/* ---------- workers and runners ---------- */

function workersOf(w: World, only?: Address): Map<Address, { worker: Worker; subs: { id: Address; at: number }[] }> {
  const all = new Map<Address, { worker: Worker; subs: { id: Address; at: number }[]; earned: Map<Address, bigint>; types: Set<string> }>()
  for (const id of w.subs.keys()) {
    const s = subOf(w, id)?.account; if (!s || (only && s.worker !== only)) continue
    let x = all.get(s.worker); if (!x) all.set(s.worker, (x = { worker: { address: s.worker, firstSeenAt: s.committedAt, lastActiveAt: 0, submissions: 0, passed: 0, failed: 0, abandoned: 0, earned: [], jobTypes: [] }, subs: [], earned: new Map(), types: new Set() }))
    const k = x.worker; k.submissions++; k.firstSeenAt = Math.min(k.firstSeenAt, s.committedAt); k.lastActiveAt = Math.max(k.lastActiveAt, s.committedAt, s.revealedAt); x.subs.push({ id, at: s.committedAt })
    if (s.state === 3) k.failed++; else if (s.state === 4) k.abandoned++; else if (s.state === 2) {
      k.passed++; const j = jobOf(w, s.job)?.account
      if (j) { x.earned.set(j.rewardMint, (x.earned.get(j.rewardMint) ?? 0n) + j.reward); const t = metaOf(w, j.metaHash)?.jobType; if (t) x.types.add(t) }
    }
  }
  for (const x of all.values()) { x.worker.earned = [...x.earned].map(([m, a]) => money(w, m, a)); x.worker.jobTypes = [...x.types].sort() }
  return all
}
export function listWorkers(w: World, q: WorkerQuery = {}): Page<Worker> {
  const sort = q.sort ?? 'passed'; if (sort !== 'passed' && sort !== 'recent') throw new BadQuery('sort is passed or recent.')
  const rows = [...workersOf(w).values()].map((x) => x.worker).sort((a, b) => (sort === 'passed' ? b.passed - a.passed : 0) || b.lastActiveAt - a.lastActiveAt || (a.address < b.address ? -1 : 1))
  return page(w, rows, (r) => r.address, q, (r) => r)
}
export const workerDetail = (w: World, address: Address): WorkerDetail | null => { const x = workersOf(w, address).get(address); return x ? { worker: x.worker, recent: x.subs.sort((a, b) => b.at - a.at).slice(0, 20).flatMap((s) => submissionView(w, s.id) ?? []) } : null }

export function runnerView(w: World, id: Address): Runner | null {
  const r = w.runners.get(id)?.account; if (!r) return null
  return { id, authority: r.authority, pool: poolRef(w, r.pool), bonded: r.bonded.toString(), locked: r.locked.toString(), unbonding: r.unbonding ? { amount: r.unbonding.toString(), availableAt: r.unbondAt } : null, verdicts: Number(r.verdicts), challenges: r.challenges, votes: r.votes, disputesWon: r.disputesWon, disputesLost: r.disputesLost, slashed: r.slashed.toString(), lastActiveAt: r.lastActive }
}
export function listRunners(w: World, q: RunnerQuery = {}): Page<Runner> {
  const rows = [...w.runners].filter(([, r]) => (!q.pool || r.account.pool === q.pool) && (!q.authority || r.account.authority === q.authority)).sort((a, b) => (b[1].account.bonded > a[1].account.bonded ? 1 : b[1].account.bonded < a[1].account.bonded ? -1 : a[0] < b[0] ? -1 : 1)).map((x) => x[0])
  return page(w, rows, (x) => x, q, (x) => runnerView(w, x))
}
export function runnerDetail(w: World, id: Address): RunnerDetail | null {
  const runner = runnerView(w, id); if (!runner) return null
  const subs = [...new Set(w.events.filter((e) => (e.type === 'verdict.proposed' || e.type === 'verdict.challenged') && e.submission && (e.data.runner === id || e.data.runner === runner.authority) && e.data.pool === w.runners.get(id)!.account.pool).map((e) => e.submission!))].reverse()
  return { runner, recent: subs.slice(0, 20).flatMap((s) => attestation(w, s) ?? []) }
}

/* ---------- one address ---------- */

/** A vote that waits to be settled: its round is over. `share` is what comes on top of the lock, null when nothing does. */
export function openVotes(w: World, authority: Address): { vote: Address; submission: Address; pool: Address; round: number; right: boolean | null; share: bigint | null }[] {
  const mine = new Map([...w.runners].filter(([, r]) => r.account.authority === authority)), out = []
  for (const [vote, v] of w.votes) {
    const x = v.account; if (!mine.has(x.runner)) continue
    for (const [submission, k] of w.attestations) {
      const a = k.account; if (k.id !== x.attestation) continue
      if (!((a.state === ATT.final && a.round === x.round) || (a.state === ATT.none && a.round === x.round + 1))) continue
      const right = a.finalSide === 0 ? null : a.finalSide === x.side ? true : a.finalSide === SIDE.neither || x.side === SIDE.neither ? null : false
      out.push({ vote, submission, pool: a.pool, round: x.round, right, share: right && a.winningWeight ? (a.slashPot * x.weight) / a.winningWeight : null })
    }
  }
  return out
}
export function claimablesOf(w: World, address: Address): Claimable[] {
  const out: Claimable[] = [], now = w.clock.now(), add = (kind: string, action: string, target: Address, amount: Money | null, text: string) => { out.push({ kind, action, target, amount, text }) }
  const title = (job: Address) => { const j = jobOf(w, job)?.account, t = j && metaOf(w, j.metaHash)?.title; return t ? `"${t}"` : 'a job without a description' }, mine = new Map<Address, Address[]>()
  for (const id of w.subs.keys()) { const s = subOf(w, id)?.account; if (s?.worker === address) mine.set(s.job, [...(mine.get(s.job) ?? []), id]) }
  for (const id of w.jobs.keys()) {
    const j = jobOf(w, id); if (!j?.live || (j.account.poster !== address && !mine.has(id))) continue
    const own = j.account.poster === address, steps = duePlan(w, id)!.plan, head = steps[0]
    if (head && head.call === 'refund') { if (own) add('refund_job', 'refundJob', id, money(w, j.account.rewardMint, j.account.reward), `Nobody passed ${title(id)}`) }
    else if (head) { const win = steps.find((s) => s.ends === 'passed'), me = win && mine.get(id)?.includes(win.submission!); add('advance', 'advanceJob', id, me ? money(w, j.account.rewardMint, j.account.reward) : null, me ? `Your result for ${title(id)} is final` : `The queue of ${title(id)} can move on`) }
    if (own && j.account.state === 1) add('close_job', 'closeJob', id, sol(w, j.lamports), `Account deposit of ${title(id)}`)
  }
  for (const [job, ids] of mine) for (const id of ids) {
    const s = subOf(w, id)!, state = submissionView(w, id)!.state; if (!s.live || state === 'committed' || state === 'revealed') continue
    add('close_submission', 'closeSubmission', id, sol(w, s.lamports), `${state === 'void' || state === 'unjudged' ? 'Deposit' : 'Account deposit'} of your work on ${title(job)}`)
  }
  for (const v of new Map(openVotes(w, address).map((x) => [x.submission, x])).values()) { const mint = w.pools.get(v.pool)?.account.bondMint ?? NATIVE_MINT, job = w.subs.get(v.submission)?.job ?? ''; add('claim_vote_share', 'claimVoteShare', v.submission, v.share ? money(w, mint, v.share) : null, v.right ? `Your vote on ${title(job)} was right` : v.right === false ? `Your vote on ${title(job)} was wrong. The bond behind it is lost` : `The vote on ${title(job)} did not decide on your side. Your bond can be free again`) }
  for (const r of w.runners.values()) if (r.account.authority === address && r.account.unbonding > 0n && now >= r.account.unbondAt) add('withdraw_bond', 'withdrawBond', r.account.pool, money(w, w.pools.get(r.account.pool)?.account.bondMint ?? NATIVE_MINT, r.account.unbonding), 'Bond you took out of the pool')
  return out
}
/** The jobs whose blobs an account page shows. */
export const jobsOf = (w: World, address: Address): Address[] => [...w.jobs.keys()].filter((id) => jobOf(w, id)?.account.poster === address || subsOf(w, id).some((s) => subOf(w, s)?.account.worker === address))
export function accountView(w: World, address: Address, balances: Money[] = []): AccountView {
  const posted = [...w.jobs.keys()].filter((id) => jobOf(w, id)?.account.poster === address).flatMap((id) => jobView(w, id) ?? []).sort((a, b) => b.createdAt - a.createdAt)
  const submissions = [...w.subs.keys()].filter((id) => subOf(w, id)?.account.worker === address).flatMap((id) => submissionView(w, id) ?? []).sort((a, b) => b.committedAt - a.committedAt || b.seq - a.seq)
  return { address, balances, posted, submissions, pendingReveals: [], runners: listRunners(w, { authority: address, limit: MOST }).items, claimables: claimablesOf(w, address) }
}

/* ---------- events and numbers ---------- */

const NAMES = ['poster', 'worker', 'authority', 'runner', 'creator', 'payee', 'onlyWorker']
/** An address matches an event that it sent or that names it. */
export const matches = (f: EventFilter, e: ChainEvent) => (!f.job || f.job === e.job) && (!f.submission || f.submission === e.submission) && (!f.types?.length || f.types.includes(e.type)) && (!f.address || f.address === e.actor || NAMES.some((k) => e.data[k] === f.address))
/** Newest first. */
export const listEvents = (w: World, q: EventQuery = {}): Page<ChainEvent> => page(w, w.events.filter((e) => matches(q, e)).reverse(), (e) => e.id, q, (e) => e)
export const eventsAfter = (w: World, id: string, f: EventFilter, most: number): ChainEvent[] => { const out: ChainEvent[] = []; for (let i = w.events.length - 1; i >= 0 && compareIds(w.events[i]!.id, id) > 0; i--) if (matches(f, w.events[i]!)) out.push(w.events[i]!); return out.slice(0, most).reverse() }

export function statsOf(w: World): Stats {
  const n = { jobsOpen: 0, jobsPaid: 0, jobsReturned: 0, submissions: 0, passed: 0, runners: w.runners.size }, locked = new Map<Address, bigint>(), paid = new Map<Address, bigint>(), bonded = new Map<Address, bigint>(), add = (m: Map<Address, bigint>, k: Address, v: bigint) => { m.set(k, (m.get(k) ?? 0n) + v) }
  for (const id of w.jobs.keys()) { const j = jobOf(w, id)?.account; if (!j) continue; if (j.state === 0) { n.jobsOpen++; add(locked, j.rewardMint, j.reward) } else if (j.state === 1) { n.jobsPaid++; add(paid, j.rewardMint, j.reward) } else n.jobsReturned++ }
  for (const id of w.subs.keys()) { const s = subOf(w, id)?.account; if (!s) continue; n.submissions++; if (s.state === 2) n.passed++ }
  for (const r of w.runners.values()) { const m = w.pools.get(r.account.pool)?.account.bondMint; if (m) add(bonded, m, r.account.bonded) }
  const list = (m: Map<Address, bigint>) => [...m].filter(([, v]) => v > 0n).map(([k, v]) => money(w, k, v))
  return { asOfSlot: w.slot, ...n, locked: list(locked), paid: list(paid), bonded: list(bonded) }
}
