// Files by their SHA-256, in the database, so that both servers of a deploy have the same ones. DESIGN.md section 11.1.
import { EMPTY_HASH, hashOf } from 'escrow-sdk/bytes'
import type { Hex32 } from 'escrow-sdk/types'
import type { BlobFacts, Need } from 'escrow-sdk/view'
import { type Db, bytesOf } from './db.ts'

export const MAX_BLOB = 1_048_576
/** How long a file may lie here that nothing refers to. */
export const LOOSE_SECS = 1800
/** What is kept in memory: the beginnings of files that pages show. */
const KEEP_BYTES = 96 * 1024 * 1024, MISSING_MS = 4000
interface Held { facts: BlobFacts | null; upTo: number; at: number }

export class Blobs {
  db: Db; maxLoose: number; now: () => number
  held = new Map<Hex32, Held>(); size = 0; loose = { bytes: 0, at: 0 }
  constructor(db: Db, maxLoose = 512 * 1024 * 1024, now: () => number = () => Math.floor(Date.now() / 1000)) { this.db = db; this.maxLoose = maxLoose; this.now = now }

  /** Stores a file. Giving it again starts its 30 minutes anew. False: there are too many files that nobody refers to. */
  async put(body: Uint8Array, pinned = false): Promise<{ hash: Hex32; len: number } | false> {
    const hash = hashOf(body), len = body.length; if (len === 0) return { hash, len }
    if (!pinned) {
      if (Date.now() - this.loose.at > 60_000) { const [r] = await this.db.query('select coalesce(sum(len), 0) as n from blobs where not pinned and at > $1', [this.now() - LOOSE_SECS]); this.loose = { bytes: Number(r.n), at: Date.now() } }
      if (this.loose.bytes + len > this.maxLoose) return false
      this.loose.bytes += len
    }
    await this.db.query('insert into blobs (hash, len, body, at, pinned) values ($1, $2, $3, $4, $5) on conflict (hash) do update set at = excluded.at, pinned = blobs.pinned or excluded.pinned', [hash, len, body, this.now(), pinned])
    this.drop(hash)
    return { hash, len }
  }
  async get(hash: Hex32): Promise<Uint8Array | null> { if (hash === EMPTY_HASH) return new Uint8Array(0); const [r] = await this.db.query('select body from blobs where hash = $1', [hash]); return r ? bytesOf(r.body) : null }
  async len(hash: Hex32): Promise<number | null> { if (hash === EMPTY_HASH) return 0; const [r] = await this.db.query('select len from blobs where hash = $1', [hash]); return r ? Number(r.len) : null }

  drop(hash: Hex32) { const h = this.held.get(hash); if (h) { this.size -= h.facts?.bytes.length ?? 0; this.held.delete(hash) } }
  /** What is in memory of a file. Null: it is not there, or was not loaded. */
  peek = (hash: Hex32): BlobFacts | null => this.held.get(hash)?.facts ?? null
  /** Gets what a view needs into memory, so that it can be drawn without waiting. */
  async load(need: Need): Promise<void> {
    const now = Date.now(), groups = new Map<number, Hex32[]>()
    for (const [hash, bytes] of need) {
      const h = this.held.get(hash)
      if (h && (h.facts ? h.upTo >= bytes || h.facts.bytes.length === h.facts.len : now - h.at < MISSING_MS)) { this.held.delete(hash); this.held.set(hash, h); continue }
      groups.set(bytes, [...(groups.get(bytes) ?? []), hash])
    }
    for (const [upTo, hashes] of groups) for (let i = 0; i < hashes.length; i += 200) {
      const part = hashes.slice(i, i + 200), rows = new Map((await this.db.query('select hash, len, substring(body from 1 for $2::int) as head from blobs where hash = any($1::text[])', [part, upTo])).map((r) => [r.hash as string, r]))
      for (const hash of part) { const r = rows.get(hash); this.drop(hash); const facts = r ? { len: Number(r.len), bytes: Uint8Array.from(bytesOf(r.head)) } : null; this.held.set(hash, { facts, upTo, at: now }); this.size += facts?.bytes.length ?? 0 }
    }
    // Oldest first out, but never what was asked for just now.
    if (this.size > KEEP_BYTES || this.held.size > 200_000) for (const hash of this.held.keys()) { if (this.size <= KEEP_BYTES / 2 && this.held.size <= 100_000) break; if (!need.has(hash)) this.drop(hash) }
  }
  /** Deletes what is older than 30 minutes and in no list. */
  async sweep(referenced: Iterable<Hex32>): Promise<number> {
    const gone = await this.db.query('delete from blobs where not pinned and at < $1 and not (hash = any($2::text[])) returning hash', [this.now() - LOOSE_SECS, [...referenced]])
    gone.forEach((r) => this.drop(r.hash)); if (gone.length) this.loose.at = 0
    return gone.length
  }
}
