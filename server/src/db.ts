// Postgres, or the same thing inside this process when there is no DATABASE_URL. The index can be read from the chain again; the blobs cannot.
import { mkdirSync } from 'node:fs'

export interface Db { query<T = any>(sql: string, params?: unknown[]): Promise<T[]>; close(): Promise<void>; kind: 'postgres' | 'inside' }

/** Only ever added to: the server before this one still runs on the same tables while both are up. */
const TABLES = [
  `create table if not exists blobs (hash text primary key, len integer not null, body bytea not null, at bigint not null, pinned boolean not null default false)`,
  `create index if not exists blobs_loose on blobs (at) where not pinned`,
  `create table if not exists assets (path text primary key, type text not null, body bytea not null, at bigint not null)`,
  `create table if not exists events (id text primary key, slot bigint not null, tx integer not null, n integer not null, at bigint not null, signature text not null, type text not null, job text, submission text, actor text, data text not null)`,
  `create index if not exists events_in_order on events (slot, tx, n)`,
  `create table if not exists cursors (program text primary key, slot bigint not null, signature text not null)`,
]
export async function openDb(url: string, dir: string): Promise<Db> {
  const db = url ? await remote(url) : await inside(dir)
  // Two servers can start at the same moment, and "if not exists" is not safe against that in Postgres.
  for (const t of TABLES) try { await db.query(t) } catch (e: any) { if (!['23505', '42P07', '42710'].includes(e?.code)) throw e }
  return db
}
async function remote(url: string): Promise<Db> {
  const { default: pg } = await import('pg')
  const pool = new pg.Pool({ connectionString: url, max: 8, idleTimeoutMillis: 60_000, connectionTimeoutMillis: 10_000 })
  pool.on('error', () => { /* an idle connection was cut; the next question opens another */ })
  return { kind: 'postgres', query: async (text, params = []) => (await pool.query(text, params.map((p) => (p instanceof Uint8Array ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : p)))).rows, close: () => pool.end() }
}
async function inside(dir: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite')
  if (dir !== 'memory') mkdirSync(dir, { recursive: true })
  const db = dir === 'memory' ? new PGlite() : new PGlite(dir)
  await db.waitReady
  return { kind: 'inside', query: async (text, params = []) => (await db.query(text, params)).rows as any, close: () => db.close() }
}
export const bytesOf = (x: unknown): Uint8Array => (x instanceof Uint8Array ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x as ArrayBuffer))
