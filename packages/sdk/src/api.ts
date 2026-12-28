/** The server's side of the SDK: reads, files and the stream of events. DESIGN.md sections 11.1 and 11.4. Everything a file says is compared with its hash. */
import { EMPTY_HASH, hashOf } from './bytes.ts'
import { Fail } from './fail.ts'
import type { ChainEvent, EventFilter, Hex32 } from './types.ts'

export interface Launch { tokenMint: string | null; xUrl: string | null }
type Query = Record<string, unknown>
const query = (q: Query = {}) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)) p.set(k, Array.isArray(v) ? v.join(',') : String(v)); const s = p.toString(); return s ? `?${s}` : '' }
export const MAX_BLOB = 1_048_576

export class Api {
  base: string; ask: typeof fetch; mirrors: string[]
  /** `base` ends in /api. Mirrors are other places that serve the two read routes for files. */
  constructor(base: string, ask: typeof fetch = (...a) => fetch(...a), mirrors: string[] = []) { this.base = base.replace(/\/+$/, ''); this.ask = ask; this.mirrors = mirrors.map((m) => m.replace(/\/+$/, '')) }

  /** Null when the server says there is no such thing. */
  async get<T>(path: string, q?: Query): Promise<T | null> {
    let res: Response
    for (let n = 0; ; n++) {
      try { res = await this.ask(`${this.base}${path}${query(q)}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) }) } catch (e) { if (n < 1) continue; throw new Fail('api_unavailable', undefined, { cause: e }) }
      if ((res.status === 429 || res.status === 503) && n < 2) { await new Promise((r) => setTimeout(r, Math.min(5, Number(res.headers.get('retry-after')) || 1) * 1000)); continue }
      break
    }
    if (res.status === 404) return null
    if (!res.ok) { const said = await res.json().then((j: { error?: { text?: string } }) => j.error?.text).catch(() => undefined); throw new Fail('api_unavailable', said) }
    try { return await res.json() as T } catch (e) { throw new Fail('api_unavailable', undefined, { cause: e }) }
  }
  async must<T>(path: string, q?: Query): Promise<T> { const v = await this.get<T>(path, q); if (v === null) throw new Fail('api_unavailable'); return v }

  /** Stores a file under its hash. Storing it twice changes nothing. */
  async put(bytes: Uint8Array, signal?: AbortSignal): Promise<Hex32> {
    const hash = hashOf(bytes); if (!bytes.length) return hash
    if (bytes.length > MAX_BLOB) throw new Fail('blob_too_large')
    let last: unknown
    for (let n = 0; n < 4; n++) {
      if (signal?.aborted) throw new Fail('aborted')
      try {
        const res = await this.ask(`${this.base}/v1/blobs`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes as BodyInit, signal: AbortSignal.timeout(60_000) })
        if (res.ok) { const j = await res.json() as { hash?: string }; if (j.hash !== hash) throw new Fail('blob_upload_failed'); return hash }
        if (res.status === 413) throw new Fail('blob_too_large')
        last = res.status; await new Promise((r) => setTimeout(r, Math.min(8, Number(res.headers.get('retry-after')) || n + 1) * 1000))
      } catch (e) { if (e instanceof Fail) throw e; last = e; await new Promise((r) => setTimeout(r, 700 * (n + 1))) }
    }
    throw new Fail('blob_upload_failed', undefined, { cause: last })
  }
  private places = (hash: Hex32) => [`${this.base}/v1/blobs/${hash}`, ...this.mirrors.map((m) => `${m}/v1/blobs/${hash}`)]
  async has(hash: Hex32): Promise<boolean> { if (hash === EMPTY_HASH) return true; for (const url of this.places(hash)) try { if ((await this.ask(url, { method: 'HEAD', signal: AbortSignal.timeout(10_000) })).ok) return true } catch { /* the next one */ } return false }
  /** The file with this hash, from the first place that has the right one. */
  async blob(hash: Hex32, o: { signal?: AbortSignal | undefined; max?: number; onBytes?: (loaded: number, total: number | null) => void } = {}): Promise<Uint8Array> {
    if (hash === EMPTY_HASH) return new Uint8Array(0)
    let wrong = false, large = false
    for (const url of this.places(hash)) try {
      const res = await this.ask(url, { signal: o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) }); if (!res.ok || !res.body) continue
      const total = Number(res.headers.get('content-length')) || null, parts: Uint8Array[] = [], max = o.max ?? MAX_BLOB; let n = 0
      for (const r = res.body.getReader(); ; ) { const { done, value } = await r.read(); if (done) break; n += value.length; if (n > max) { void r.cancel(); large = true; break } parts.push(value); o.onBytes?.(n, total) }
      if (n > max) continue
      const all = new Uint8Array(n); let at = 0; for (const p of parts) { all.set(p, at); at += p.length }
      if (hashOf(all) === hash) return all
      wrong = true
    } catch { if (o.signal?.aborted) throw new Fail('aborted') }
    throw new Fail(wrong ? 'hash_mismatch' : large ? 'blob_too_large' : 'blob_missing')
  }

  /** Calls back for every event that matches, and once more with null after a gap, because something may have been missed. Returns the way to stop. */
  stream(filter: EventFilter, onEvent: (e: ChainEvent | null) => void, onLaunch: (l: Launch) => void = () => {}): () => void {
    const url = `${this.base}/v1/stream${query(filter as Query)}`, take = (type: string, data: string) => { try { const v = JSON.parse(data); if (type === 'launch') onLaunch(v); else onEvent(v) } catch { /* not for us */ } }
    if (typeof EventSource !== 'undefined') {
      let broke = false; const s = new EventSource(url)
      s.onmessage = (m) => take('message', m.data); s.addEventListener('launch', (m) => take('launch', (m as MessageEvent).data)); s.onerror = () => { broke = true }; s.onopen = () => { if (broke) { broke = false; onEvent(null) } }
      return () => s.close()
    }
    const stop = new AbortController(); let last = '', opened = false
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const res = await this.ask(url, { headers: { accept: 'text/event-stream', ...(last ? { 'last-event-id': last } : {}) }, signal: stop.signal }); if (!res.ok || !res.body) throw new Error(String(res.status))
          if (opened) onEvent(null); opened = true
          let rest = ''; const text = new TextDecoder()
          for (const r = res.body.getReader(); ; ) {
            const { done, value } = await r.read(); if (done) break
            rest += text.decode(value, { stream: true }); const blocks = rest.split('\n\n'); rest = blocks.pop()!
            for (const b of blocks) { let type = 'message', data = ''; for (const l of b.split('\n')) { if (l.startsWith('data: ')) data += l.slice(6); else if (l.startsWith('event: ')) type = l.slice(7); else if (l.startsWith('id: ')) last = l.slice(4) } if (data) take(type, data) }
          }
        } catch { /* again below */ }
        await new Promise((r) => { const t = setTimeout(r, 2000); stop.signal.addEventListener('abort', () => { clearTimeout(t); r(0) }, { once: true }) })
      }
    })()
    return () => stop.abort()
  }
}
