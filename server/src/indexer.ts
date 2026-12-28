// Follows the programs on the chain and keeps a `World` (packages/sdk/src/view.ts) that every route is answered from. DESIGN.md sections 11.2 and 11.3.
//
// Events come from the transactions of the core and the replay verifier, accounts are read again whenever a transaction wrote them, and all of them
// every few minutes. Events are stored under an id that only their place on the chain decides, so two servers on one database write the same rows,
// and one that starts later goes on where the other is. Each keeps its own `World`.
import { address, hex, unbase64 } from 'escrow-sdk/bytes'
import { eventsOf } from 'escrow-sdk/events'
import { type ConfigAccount, kindOf, readConfig } from 'escrow-sdk/layout'
import { CORE, NATIVE_MINT, REPLAY_VERIFIER, STATE_VERIFIER, pda } from 'escrow-sdk/programs'
import { type Rpc, RpcDown, RpcError, getAccounts } from 'escrow-sdk/rpc'
import type { Address, ChainEvent, Hex32 } from 'escrow-sdk/types'
import { type Need, type PoolPolicy, type RegistryData, type RuleText, WHOLE, type World, blobsOf, conditionsNow, createWorld, duePlan, jobOf, mintInfo, putAccount, putEvent, settleIds } from 'escrow-sdk/view'
import type { Blobs } from './blobs.ts'
import type { Db } from './db.ts'

/** How far behind the last known place every look goes back, because nodes do not all know the same at the same moment. */
const BACK_SLOTS = 60, AT_ONCE = 4, KEEP_SECS = 90 * 86_400
interface Row { signature: string; slot: number; index: number | null; at: number | null; failed: boolean }
export interface Options { db: Db; rpc: Rpc; blobs: Blobs; registry: RegistryData; pool: PoolPolicy; rule: RuleText; every: number; refreshEvery: number; now?: () => number; log?: (s: string) => void }

export class Indexer {
  db: Db; rpc: Rpc; blobs: Blobs; every: number; refreshEvery: number; now: () => number; log: (s: string) => void
  world: World
  /** Null: not known yet. False: the core, a verifier or the config account is not on this cluster. */
  live: boolean | null = null
  config: ConfigAccount | null = null
  /** Who can change a program. Null: nobody. */
  authorities = new Map<Address, Address | null>()
  /** True after the first complete pass. */
  first = false; caughtUpAt = 0; error: string | null = null; hidden = 0
  head = { slot: 0, at: Date.now() }
  done = new Set<string>(); next = new Map<Address, number>(); heard = new Set<(e: ChainEvent) => void>()
  at = { facts: 0, refresh: 0, speed: 0, conditions: 0, mints: 0, sweep: 0 }
  /** Accounts that a transaction wrote and that have not been read since, and the slot of the last such transaction. */
  dirty = new Set<Address>(); dirtySlot = 0
  asked = new Map<Address, number>(); tries = new Map<string, number>()
  timer: ReturnType<typeof setTimeout> | null = null; on = false; over = false; running: Promise<void> | null = null

  constructor(o: Options) {
    this.db = o.db; this.rpc = o.rpc; this.blobs = o.blobs; this.every = o.every; this.refreshEvery = o.refreshEvery; this.now = o.now ?? (() => Math.floor(Date.now() / 1000)); this.log = o.log ?? (() => {})
    const clock = { now: () => this.now(), slot: () => (this.head.slot ? this.head.slot + Math.floor((Date.now() - this.head.at) / this.world.clock.msPerSlot) : 0), msPerSlot: 218 }
    this.world = createWorld({ registry: o.registry, pool: o.pool, rule: o.rule, blob: this.blobs.peek, clock, immutable: (p) => !this.live || (this.authorities.get(p) ?? null) === null })
  }
  tell(e: ChainEvent) { for (const f of this.heard) f(e) }

  async start() {
    // The place first, then the events: the server that is still running writes them the other way round, so nothing falls between.
    const cursors = await this.db.query('select program, slot from cursors')
    for (const c of cursors) this.cursor.set(c.program, Number(c.slot))
    for (const r of await this.db.query('select * from events order by slot, tx, n')) this.keep({ id: r.id, slot: Number(r.slot), at: Number(r.at), signature: r.signature, type: r.type, job: r.job, submission: r.submission, actor: r.actor, data: JSON.parse(r.data) })
    await settleIds(this.world)
    // It may have been told to stop while it was reading.
    if (this.over) return
    this.on = true; await this.turn()
  }
  async stop() { this.over = true; this.on = false; if (this.timer) clearTimeout(this.timer); this.timer = null; await this.running?.catch(() => {}) }
  turn(): Promise<void> {
    const began = Date.now(); this.timer = null
    return (this.running = this.pass().then(() => { if (this.error) this.log('index: Solana answers again'); this.error = null }, (e: Error) => { if (!this.error) this.log(`index: ${e.message} (still trying)`); this.error = e.message }).then(() => { if (!this.on) return; const every = Date.now() < this.quickUntil ? Math.min(1000, this.every) : this.every; this.timer = setTimeout(() => void this.turn(), Math.max(every / 4, every - (Date.now() - began))) }))
  }
  cursor = new Map<Address, number>()
  keep(e: ChainEvent): boolean { this.done.add(e.signature); return putEvent(this.world, e) }

  /** One look at the chain. */
  async pass() {
    const w = this.world, t = Date.now()
    if (t - this.at.facts > (this.live ? 60_000 : Math.min(30_000, this.every * 8))) { await this.facts(); this.at.facts = t }
    if (t - this.at.speed > 600_000) { this.at.speed = t; await this.speed().catch(() => { /* the last known speed will do */ }) }
    const slot = await this.rpc<number>('getSlot', [{ commitment: 'confirmed' }]); if (slot >= this.head.slot) this.head = { slot, at: Date.now() }
    if (this.live || w.events.length) {
      const late = await this.follow()
      if (t - this.at.refresh > this.refreshEvery) { await this.refresh(); this.at.refresh = t; this.dirty.clear() } else if (this.dirty.size) { const all = [...this.dirty]; await this.read(all, Math.max(slot, this.dirtySlot)); for (const a of all) this.dirty.delete(a) }
      await this.mints(); await this.conditions(); await this.texts()
      // What was read counts, and the rest is asked for with the next look. Until then this index is not up to date.
      if (late) { this.wake(); throw late }
    }
    w.slot = Math.max(w.slot, slot); this.first = true; this.caughtUpAt = Date.now()
    this.wake()
    if (t - this.at.sweep > 600_000) { if (this.at.sweep) await this.sweep(); this.at.sweep = t }
  }

  /** Whether the programs are there, who can change them, and the config. */
  async facts() {
    const programs = [CORE, STATE_VERIFIER, REPLAY_VERIFIER], ids = [...programs, await pda.config(), ...(await Promise.all(programs.map(pda.programData)))]
    const r = await this.rpc('getMultipleAccounts', [ids, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 140 } }]), a = r.value as any[], data = (i: number) => (a[i] ? unbase64(a[i].data[0]) : new Uint8Array(0))
    const config = a[3]?.owner === CORE && kindOf(data(3)) === 'config' ? readConfig(data(3)) : null, there = programs.every((_, i) => a[i]?.executable && a[4 + i]), live = there && config !== null
    // The program data account: a tag, the slot of the last change, then the address that may change the program, if there is one.
    programs.forEach((p, i) => { const d = data(4 + i); if (d.length >= 45) this.authorities.set(p, d[12] === 1 ? address(d.slice(13, 45)) : null) })
    // Programs go away only after they stopped taking jobs. Any other answer that says so comes from a node that is not up to date.
    if (this.live && !live && !this.config?.closedAt) return
    if (live !== this.live) this.log(live ? 'index: the programs are on this cluster' : this.live ? 'index: the programs were closed' : 'index: the programs are not on this cluster yet. Lists stay empty until they are')
    this.live = live
    if (config) this.config = config
  }
  async speed() { const r = await this.rpc<{ numSlots: number; samplePeriodSecs: number }[]>('getRecentPerformanceSamples', [5]), slots = r.reduce((n, x) => n + x.numSlots, 0), ms = (r.reduce((n, x) => n + x.samplePeriodSecs, 0) * 1000) / slots; if (ms > 20 && ms < 2000) this.world.clock.msPerSlot = Math.round(ms) }

  /** New transactions of both programs, oldest first. Returns why it could not read all of them, if so. */
  async follow(): Promise<Error | null> {
    const rows = new Map<string, Row>(), newest = new Map<Address, Row>()
    for (const program of [CORE, REPLAY_VERIFIER]) {
      const from = (this.cursor.get(program) ?? -1) - BACK_SLOTS; let before: string | undefined
      for (;;) {
        const part = await this.rpc<any[]>('getSignaturesForAddress', [program, { limit: from < 0 || before ? 1000 : 100, commitment: 'confirmed', ...(before ? { before } : {}) }])
        for (const x of part) if (x.slot >= from) { const row: Row = { signature: x.signature, slot: x.slot, index: x.transactionIndex ?? null, at: x.blockTime ?? null, failed: x.err !== null }; if (!newest.has(program)) newest.set(program, row); rows.set(x.signature, row) }
        const last = part.at(-1); if (!last || last.slot < from || part.length < (from < 0 || before ? 1000 : 100)) break
        before = last.signature
      }
    }
    // A failed transaction changed nothing, whatever its log says.
    const fresh = [...rows.values()].filter((r) => !r.failed && !this.done.has(r.signature)).sort((a, b) => a.slot - b.slot || (a.index ?? 0) - (b.index ?? 0)); let stuck = Infinity, late: Error | null = null
    for (let i = 0; i < fresh.length && !late; i += AT_ONCE) {
      const part = fresh.slice(i, i + AT_ONCE), got = await Promise.all(part.map((r) => this.transaction(r).catch((e: Error) => e)))
      for (const [k, x] of got.entries()) {
        const row = part[k]!
        if (x instanceof Error) late ??= x
        if (x === null || x instanceof Error) { stuck = Math.min(stuck, row.slot); continue }
        x.wrote.forEach((a) => this.dirty.add(a)); this.dirtySlot = Math.max(this.dirtySlot, row.slot); await this.store(x.events); this.done.add(row.signature)
      }
      if (this.first && fresh.length > 200 && i % 200 === 0) this.log(`index: ${i} of ${fresh.length} transactions read`)
    }
    for (const [program, row] of newest) {
      const to = Math.min(row.slot, stuck - 1); if (to <= (this.cursor.get(program) ?? -1)) continue
      this.cursor.set(program, to); await this.db.query('insert into cursors (program, slot, signature) values ($1, $2, $3) on conflict (program) do update set slot = excluded.slot, signature = excluded.signature where cursors.slot < excluded.slot', [program, to, row.signature])
    }
    if (this.done.size > 50_000) { const keep = new Set([...this.done].slice(-20_000)); for (const r of rows.keys()) if (this.done.has(r)) keep.add(r); this.done = keep }
    return late
  }
  /** Null: the node does not have it yet, so it is asked for again with the next look. */
  async transaction(row: Row): Promise<{ events: ChainEvent[]; wrote: Address[] } | null> {
    const t = await this.rpc('getTransaction', [row.signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }])
    if (!t) {
      const n = (this.tries.get(row.signature) ?? 0) + 1; this.tries.set(row.signature, n)
      if (n < 15) return null
      this.hidden++; this.log(`index: the nodes do not have transaction ${row.signature}, so its events are missing`); this.tries.delete(row.signature); return { events: [], wrote: [] }
    }
    this.tries.delete(row.signature)
    const m = t.transaction.message, keys = m.accountKeys as Address[], h = m.header, writable = keys.filter((_, i) => i < h.numRequiredSignatures - h.numReadonlySignedAccounts || (i >= h.numRequiredSignatures && i < keys.length - h.numReadonlyUnsignedAccounts))
    if (t.meta.err) return { events: [], wrote: [] }
    const logs = (t.meta.logMessages ?? []) as string[]; if (logs.includes('Log truncated')) { this.hidden++; this.log(`index: the log of ${row.signature} is cut, so events may be missing. Accounts are right all the same`) }
    const found = eventsOf(logs), index = row.index ?? t.transactionIndex ?? (found.length ? await this.place(t.slot, row.signature) : 0)
    const events = found.map(({ type, data: { job, submission, ...data } }, n): ChainEvent => ({ id: `${t.slot}:${index}:${n}`, slot: t.slot, at: t.blockTime ?? row.at ?? this.now(), signature: row.signature, type, job: (job as Address | undefined) ?? null, submission: (submission as Address | undefined) ?? null, actor: keys[0] ?? null, data }))
    return { events, wrote: [...writable, ...((t.meta.loadedAddresses?.writable ?? []) as Address[])] }
  }
  /** For nodes that do not say where in its block a transaction stands. */
  async place(slot: number, signature: string): Promise<number> { const b = await this.rpc('getBlock', [slot, { transactionDetails: 'signatures', rewards: false, commitment: 'confirmed', maxSupportedTransactionVersion: 1 }]); const i = (b?.signatures as string[] | undefined)?.indexOf(signature) ?? -1; if (i < 0) throw new Error('a node does not know its own block'); return i }
  async store(events: ChainEvent[]) {
    if (!events.length) return
    // All events of a transaction in one statement: a server that is cut off here leaves all of them or none.
    await this.db.query(`insert into events (id, slot, tx, n, at, signature, type, job, submission, actor, data) values ${events.map((_, i) => `(${Array.from({ length: 11 }, (_, k) => `$${11 * i + k + 1}`).join(', ')})`).join(', ')} on conflict (id) do nothing`, events.flatMap((e) => [e.id, ...e.id.split(':').map(Number), e.at, e.signature, e.type, e.job, e.submission, e.actor, JSON.stringify(e.data)]))
    const news = events.filter((e) => this.keep(e)); if (!news.length) return
    await settleIds(this.world, news); this.unsaid.push(...news)
    for (const e of news) if (e.job) this.next.delete(e.job)
  }
  /** Events wait here until the accounts are read, so that a page that asks at once gets the new state. */
  unsaid: ChainEvent[] = []

  /** Reads accounts again. */
  async read(addresses: Address[], slot: number) {
    for (let i = 0; i < addresses.length; i += 100) {
      const part = addresses.slice(i, i + 100), r = await this.rpc('getMultipleAccounts', [part, { encoding: 'base64', commitment: 'confirmed', minContextSlot: slot }])
      part.forEach((a, k) => { const x = r.value[k]; putAccount(this.world, a, x && (x.owner === CORE || x.owner === REPLAY_VERIFIER) ? { owner: x.owner, lamports: BigInt(x.lamports), data: unbase64(x.data[0]) } : null, r.context.slot) })
    }
  }
  /** An address that somebody asks for and that is not here may be a few seconds old, so the chain is asked before the answer is no. */
  async seek(address: Address) { const t = Date.now(); if (t - (this.missed.get(address) ?? 0) < 3000) return; this.missed.set(address, t); if (this.missed.size > 10_000) this.missed.clear(); await this.read([address], 0); this.hurry() }
  missed = new Map<Address, number>(); quickUntil = 0
  /** Somebody has just sent something: look every second for a while. */
  hurry() { if (Date.now() < this.quickUntil - 15_000) return; this.quickUntil = Date.now() + 20_000; if (this.timer && this.every > 1000) { clearTimeout(this.timer); this.timer = setTimeout(() => void this.turn(), 800) } }
  /** All accounts of both programs. Where no node answers that question, they are asked for the ones the events name. */
  async refresh() {
    const w = this.world, known = () => [...w.jobs.values(), ...w.subs.values()].filter((r) => r.live).map((r) => r.id).concat([...w.attestations.values()].map((a) => a.id), [...w.pools.keys()], [...w.runners.keys()], [...w.votes.keys()])
    try {
      for (const program of [CORE, REPLAY_VERIFIER]) {
        const r = await this.rpc('getProgramAccounts', [program, { encoding: 'base64', commitment: 'confirmed', withContext: true }]), seen = new Set<Address>(), slot = r.context.slot as number
        for (const x of r.value) { seen.add(x.pubkey); putAccount(w, x.pubkey, { owner: x.account.owner, lamports: BigInt(x.account.lamports), data: unbase64(x.account.data[0]) }, slot) }
        const mine = program === CORE ? new Set([...w.jobs.keys(), ...w.subs.keys()]) : null
        for (const a of known()) if (!seen.has(a) && (mine ? mine.has(a) : !w.jobs.has(a) && !w.subs.has(a))) putAccount(w, a, null, slot)
      }
    } catch (e) {
      if (!(e instanceof RpcError || e instanceof RpcDown)) throw e
      const named = new Set<Address>(known())
      for (const x of w.events) for (const v of [x.job, x.submission, x.submission && w.attestationIds.get(x.submission), x.data.pool, x.data.runner]) if (typeof v === 'string') named.add(v)
      for (const x of w.events) if (x.type === 'verdict.voted' && x.submission) named.add(await pda.vote(w.attestationIds.get(x.submission)!, x.data.round as number, w.runners.has(x.data.runner as Address) ? x.data.runner as Address : await pda.runner(x.data.pool as Address, x.data.runner as Address)))
      await this.read([...named], 0)
    }
  }
  /** Facts about every mint that a job or a pool uses, and about the listed ones. */
  async mints() {
    const w = this.world, t = Date.now(), want = new Set<Address>(w.registry.mints.map((m) => m.id)); for (const id of w.jobs.keys()) want.add(jobOf(w, id)?.account.rewardMint ?? NATIVE_MINT); for (const p of w.pools.values()) want.add(p.account.bondMint)
    await this.readMints([...want].filter((m) => t - (this.asked.get(m) ?? 0) > 3_600_000))
  }
  async readMints(ids: Address[]) {
    const w = this.world, list = ids.filter((m) => m !== NATIVE_MINT); if (!list.length) return
    const { accounts } = await getAccounts(this.rpc, list)
    list.forEach((id, i) => { this.asked.set(id, Date.now()); const m = mintInfo(id, accounts[i] ?? null, w.registry.mints.find((x) => x.id === id) ?? null); if (m) w.mints.set(id, m) })
  }
  /** Puts the project's own token on the list, once it is public. */
  async adopt(mint: Address) { const w = this.world; await this.readMints([mint]); const m = w.mints.get(mint); if (!m) return false; if (!w.registry.mints.some((x) => x.id === mint)) { const mine = { ...m, listed: true }; w.registry = { ...w.registry, mints: [...w.registry.mints, mine] }; w.mints.set(mint, mine) } return true }

  /** The accounts that open state jobs look at. */
  async conditions() {
    if (Date.now() - this.at.conditions < Math.max(12_000, this.every * 3) && this.at.conditions) return
    this.at.conditions = Date.now(); const w = this.world, jobs = new Map<string, Address[]>()
    for (const id of w.jobs.keys()) { const j = jobOf(w, id)?.account; if (j?.state === 0 && j.verifier === STATE_VERIFIER) { const k = hex(j.checkData); jobs.set(k, [...(jobs.get(k) ?? []), id]) } }
    if (!jobs.size) { w.holds.clear(); return }
    const now = await conditionsNow(this.rpc, [...jobs.keys()]), before = new Map(w.holds); w.holds.clear()
    for (const [k, o] of now) { w.holds.set(k, o.pass); if (before.has(k) && before.get(k) !== o.pass) for (const id of jobs.get(k)!) this.next.set(id, 0) }
  }
  /** Titles of all jobs stay in memory, because lists are searched by them. */
  async texts(jobs: Iterable<Address> = this.world.jobs.keys()) { const n: Need = new Map(); for (const id of jobs) { const j = jobOf(this.world, id); if (j) n.set(j.account.metaHash, WHOLE) } await this.blobs.load(n) }

  /** Says the new events, and says of a job whose turn moved on with the time that it did. */
  wake() {
    const w = this.world, now = this.now(), events = this.unsaid; this.unsaid = []
    for (const e of events.sort((a, b) => a.slot - b.slot || (a.id < b.id ? -1 : 1))) this.tell(e)
    for (const id of w.jobs.keys()) {
      const at = this.next.get(id); if (at !== undefined && at > now) continue
      const j = jobOf(w, id); if (!j?.live || j.account.state !== 0) { this.next.delete(id); continue }
      this.next.set(id, duePlan(w, id)?.next ?? Infinity)
      if (at !== undefined) this.tell({ id: '', slot: w.clock.slot(), at: now, signature: '', type: 'clock', job: id, submission: null, actor: null, data: {} })
    }
  }
  /** Every file that a job refers to, until 90 days after it ended. */
  async referenced(): Promise<Set<Hex32>> {
    const w = this.world, out = new Set<Hex32>(), jobs = [...w.jobs.keys()].filter((id) => { const r = w.jobs.get(id)!, j = jobOf(w, id)?.account, end = r.events.findLast((e) => e.type === 'job.paid' || e.type === 'job.returned'); return j && (j.state === 0 || (end?.at ?? (j.paidAt || this.now())) > this.now() - KEEP_SECS) })
    for (let i = 0; i < jobs.length; i += 200) { const part = jobs.slice(i, i + 200), all: Need = new Map(); await this.texts(part); for (const id of part) blobsOf(w, id, all); for (const h of all.keys()) out.add(h) }
    return out
  }
  /** Only an index that is up to date may say that nobody needs a file. */
  async sweep() { if (this.error || !this.first || Date.now() - this.caughtUpAt > 60_000) return 0; const n = await this.blobs.sweep(await this.referenced()); if (n) this.log(`blobs: ${n} that nobody refers to are deleted`); return n }

  health() { const slot = this.world.clock.slot(), indexed = this.world.slot; return { slot, indexedSlot: indexed, lagSlots: Math.max(0, slot - indexed) } }
}
