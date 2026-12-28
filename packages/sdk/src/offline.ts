/**
 * The same reads without a server: every account of the programs from one node, and files by hash from wherever they are given.
 * What only events can tell is left out: timelines are empty, accounts that were closed are gone, and there is no event list.
 */
import { Api } from './api.ts'
import { EMPTY_HASH, Reader, base58 } from './bytes.ts'
import { ruleText } from './encoders.ts'
import { readConfig, type ConfigAccount } from './layout.ts'
import { ARTIFACT_GRACE_SECS, CORE, LOADER, MAX_DEADLINE_SECS, MAX_VERDICT_TIMEOUT_SECS, MIN_DEADLINE_SECS, MIN_VERDICT_TIMEOUT_SECS, NATIVE_MINT, REPLAY_VERIFIER, REVEAL_SLOTS, STATE_VERIFIER, TOKEN, TOKEN_2022, pda } from './programs.ts'
import { getAccounts, getProgramAccounts, type Rpc } from './rpc.ts'
import type { Reads } from './client.ts'
import type { Address, Hex32, MintInfo, Money, ProtocolInfo, VerifierInfo } from './types.ts'
import * as view from './view.ts'

/** SOL, the least a front end lists. */
export const SOL: MintInfo = { id: NATIVE_MINT, symbol: 'SOL', name: 'Solana', decimals: 9, program: 'native', listed: true, extensions: [], accepted: true, refusedBecause: null, canFreeze: false }
export const verifiersOf = (engineId: Hex32 | null): VerifierInfo[] => [
  { id: STATE_VERIFIER, name: 'state', abi: 1, version: 1, label: 'On-chain condition', summary: 'The chain reads one account and compares it with the value in the job.', strength: 'chain', finality: 'instant', immutable: true, replay: { mode: 'chain', engineId: null } },
  { id: REPLAY_VERIFIER, name: 'replay', abi: 1, version: 1, label: 'Replayable check', summary: 'A sandboxed program judges the work. Bonded runners report the result and anyone can run it again.', strength: 'bonded', finality: 'window', immutable: true, replay: { mode: 'engine', engineId } },
]
/** A registry that lists no templates: jobs are shown by their hashes and their metadata. */
export const bareRegistry = (): view.RegistryData => ({ version: 1, updatedAt: 0, verifiers: verifiersOf(null), mints: [SOL], templates: [], jobTypes: [] })

export interface OfflineOptions {
  rpc: Rpc
  registry?: view.RegistryData | undefined
  /** Places that serve files by hash: `<base>/v1/blobs/<hash>`. */
  blobMirrors?: string[] | undefined
  /** Where engine.wasm is, when check runs are wanted. */
  engine?: { id: Hex32; url: string } | undefined
  defaultPool?: Address | undefined
  fetch?: typeof fetch | undefined
  /** How long one reading of the chain is good for, in milliseconds. */
  freshMs?: number | undefined
}

export function offlineReads(o: OfflineOptions): Reads {
  const { rpc } = o, files = o.blobMirrors?.length ? new Api(o.blobMirrors[0]!, o.fetch, o.blobMirrors.slice(1)) : null, kept = new Map<Hex32, view.BlobFacts | null>([[EMPTY_HASH, { len: 0, bytes: new Uint8Array(0) }]]), data = o.registry ?? bareRegistry()
  let head = { slot: 0, at: Date.now() }, cluster = 'mainnet-beta', live = false, settings: ConfigAccount | null = null; const authorities = new Map<Address, Address | null>()
  const fresh = () => view.createWorld({
    registry: data, rule: ruleText, blob: (h) => kept.get(h) ?? null, blobUrl: (h) => (o.blobMirrors?.length ? `${o.blobMirrors[0]!.replace(/\/+$/, '')}/v1/blobs/${h}` : ''), immutable: (p) => (authorities.get(p) ?? null) === null,
    pool: { listed: [], defaultPool: o.defaultPool ?? null, tokenPool: null, tokenPoolMinRunners: 2, engineId: o.engine?.id ?? null },
    clock: { now: () => Math.floor(Date.now() / 1000), slot: () => (head.slot ? head.slot + Math.floor((Date.now() - head.at) / 218) : 0), msPerSlot: 218 },
  })
  let world = fresh(), at = 0, reading: Promise<void> | null = null

  async function read() {
    const next = fresh(), programs = [CORE, STATE_VERIFIER, REPLAY_VERIFIER], [genesis, core, replay, facts] = await Promise.all([rpc<string>('getGenesisHash'), getProgramAccounts(rpc, CORE), getProgramAccounts(rpc, REPLAY_VERIFIER), Promise.all([pda.config(), ...programs.map(pda.programData)]).then((ids) => getAccounts(rpc, ids))])
    cluster = ({ '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d': 'mainnet-beta', EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: 'devnet' } as Record<string, string>)[genesis] ?? 'localnet'
    const [config, ...code] = facts.accounts; head = { slot: facts.slot, at: Date.now() }; live = config?.owner === CORE && code.every((a) => a?.owner === LOADER); settings = live ? readConfig(config!.data) : null
    programs.forEach((p, i) => { const d = code[i]?.data; authorities.set(p, d && d.length >= 45 && d[12] === 1 ? base58(d.slice(13, 45)) : null) })
    for (const [l, slot] of [[core.accounts, core.slot], [replay.accounts, replay.slot]] as const) for (const a of l) view.putAccount(next, a.address, a, slot)
    next.slot = Math.min(core.slot, replay.slot)
    const strange = [...new Set([...[...next.jobs.values()].flatMap((j) => (j.live ? [j.live.account.rewardMint] : [])), ...[...next.pools.values()].map((p) => p.account.bondMint)])].filter((m) => !next.mints.has(m)), found = strange.length ? (await getAccounts(rpc, strange)).accounts : []
    strange.forEach((m, i) => { const info = view.mintInfo(m, found[i] ?? null); if (info) next.mints.set(m, info) })
    world = next; at = Date.now()
  }
  const now = async () => { if (Date.now() - at > (o.freshMs ?? 5000)) await (reading ??= read().finally(() => { reading = null })); return world }
  async function load(n: view.Need) { if (files) await Promise.all([...n.keys()].filter((h) => !kept.has(h)).map(async (h) => { try { const bytes = await files.blob(h); kept.set(h, { len: bytes.length, bytes }) } catch { /* shown as missing, asked for again next time */ } })) }
  /** State conditions of these jobs, looked at now. */
  async function look(w: view.World, ids: Address[]) { const checks = ids.flatMap((id) => { const j = view.jobOf(w, id)?.account; return j?.verifier === STATE_VERIFIER && j.state === 0 ? [Array.from(j.checkData, (b) => b.toString(16).padStart(2, '0')).join('')] : [] }); if (checks.length) for (const [k, v] of await view.conditionsNow(rpc, checks)) w.holds.set(k, v.pass) }
  const full = async (w: view.World, ids: Address[]) => { const n: view.Need = new Map(); for (const id of ids) view.blobsOf(w, id, n); await Promise.all([load(n), look(w, ids)]) }
  const subsFull = async (w: view.World, ids: Address[]) => { const n: view.Need = new Map(); for (const id of ids) view.subBlobs(w, id, n); await Promise.all([load(n), full(w, [...new Set(ids.flatMap((id) => view.subOf(w, id)?.account.job ?? []))])]) }
  async function balances(who: Address): Promise<Money[]> {
    const tokens = data.mints.filter((m) => m.id !== NATIVE_MINT), at = await Promise.all(tokens.map((m) => pda.tokens(who, m.id, m.program === 'token-2022' ? TOKEN_2022 : TOKEN))), { accounts: [own, ...held] } = await getAccounts(rpc, [who, ...at])
    return [view.money(world, NATIVE_MINT, own?.lamports ?? 0n), ...tokens.flatMap((m, i) => { const d = held[i]?.data, n = d && d.length >= 165 ? new Reader(d, 64).u64() : 0n; return n > 0n ? [view.money(world, m.id, n)] : [] })]
  }
  const protocol = async (): Promise<ProtocolInfo> => {
    const w = await now()
    return {
      cluster, core: { programId: CORE, rulesVersion: 1, upgradeAuthority: authorities.get(CORE) ?? null, verifiedBuild: 'unknown', verifiedBuildUrl: null, sourceUrl: null, sourceCommit: null, live, closedAt: settings?.closedAt ?? null },
      params: { serviceBps: settings?.serviceBps ?? 0, revealSlots: REVEAL_SLOTS, artifactGraceSecs: ARTIFACT_GRACE_SECS, minDeadlineSecs: MIN_DEADLINE_SECS, maxDeadlineSecs: MAX_DEADLINE_SECS, minVerdictTimeoutSecs: MIN_VERDICT_TIMEOUT_SECS, maxVerdictTimeoutSecs: MAX_VERDICT_TIMEOUT_SECS, maxRewards: [] },
      limits: { maxMetaLen: 16_384, maxCheckLen: 1_048_576, maxParamsLen: 262_144, maxArtifactLen: 1_048_576, maxOutputLen: 4096, maxFuel: '20000000000', maxTitleLen: 80, maxDescriptionLen: 4000, maxTags: 5, maxTagLen: 24, maxInputs: 8, maxInputLen: 1_048_576 },
      engine: { id: o.engine?.id ?? '', version: o.engine ? '1' : '', url: o.engine?.url ?? '', len: 0 }, defaults: { poolId: view.defaultPool(w), verifyPay: '2000000', commitDeposit: '2000000', fuelLimit: '2000000000', deadlineSecs: 259_200 },
      slot: { current: w.clock.slot(), msPerSlot: 218 }, tokenMint: null, xUrl: null, packages: { sdk: '', cli: '', mcp: '' },
    }
  }
  return {
    getProtocol: protocol,
    getHealth: async () => { const w = await now(); return { ok: true, version: 'node', slot: w.clock.slot(), indexedSlot: w.slot, lagSlots: Math.max(0, w.clock.slot() - w.slot) } },
    getRegistry: async () => view.registryOf(await now()),
    getStats: async () => view.statsOf(await now()),
    // a search by title or kind needs the metadata of every job, not only of the page
    listJobs: async (q = {}) => { const w = await now(); if (q.q || q.jobTypes?.length) { const n: view.Need = new Map(); for (const id of w.jobs.keys()) view.rowBlobs(w, id, n); await load(n) } await look(w, [...w.jobs.keys()]); const p = await view.listJobs(w, q, (ids) => full(w, ids)); return { ...p, counts: null } },
    getJob: async (id) => { const w = await now(); if (!view.jobOf(w, id)) return null; await full(w, [id]); await subsFull(w, view.subsOf(w, id)); return view.jobDetail(w, id) },
    getSubmission: async (id) => { const w = await now(); if (!view.subOf(w, id)) return null; await subsFull(w, [id]); return view.submissionDetail(w, id) },
    listWorkers: async (q = {}) => view.listWorkers(await now(), q),
    getWorker: async (a) => { const w = await now(), d = view.workerDetail(w, a); if (!d) return null; await subsFull(w, d.recent.map((s) => s.id)); return view.workerDetail(w, a) },
    listPools: async () => view.poolInfos(await now()),
    listRunners: async (q = {}) => view.listRunners(await now(), q),
    getRunner: async (id) => view.runnerDetail(await now(), id),
    listDisputes: async (q = {}) => { const w = await now(), p = view.listDisputes(w, q); await subsFull(w, p.items.map((x) => x.submission.id)); return view.listDisputes(w, q) },
    getAccount: async (a) => { const w = await now(), [money] = await Promise.all([balances(a), full(w, view.jobsOf(w, a))]); await subsFull(w, view.jobsOf(w, a).flatMap((j) => view.subsOf(w, j))); return view.accountView(w, a, money) },
    listEvents: async () => ({ items: [], next: null, asOfSlot: (await now()).slot }),
  }
}
