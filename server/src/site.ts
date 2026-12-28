// The built site. Files with a hash in their name are good for a year, everything else is asked for again.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { packed } from 'escrow-sdk/bytes'
import { type Db, bytesOf } from './db.ts'

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.tgz': 'application/gzip', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.glb': 'model/gltf-binary' }
export interface Asset { type: string; body: Buffer; br: Buffer | null; gz: Buffer | null; tag: string; forever: boolean }
const sha = (b: Buffer | string, as: 'hex' | 'base64') => createHash('sha256').update(b).digest(as)
export const asset = (body: Buffer, type: string, forever: boolean): Asset => {
  const small = /text|javascript|json|svg|wasm|xml|gltf/.test(type) && body.length > 800
  return { type, body, br: small ? brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: body.length > 1e6 ? 5 : 9 } }) : null, gz: small ? gzipSync(body) : null, tag: `"${sha(body, 'hex').slice(0, 20)}"`, forever }
}
export function site(dir: string, db: Db, engine: { id: string; body: Buffer }) {
  const files = new Map<string, Asset>()
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n), path = `/${relative(dir, p).split('\\').join('/')}`; if (statSync(p).isDirectory()) walk(p); else files.set(path, asset(readFileSync(p), TYPES[extname(n)] ?? 'application/octet-stream', /^\/assets\/.*-[\w-]{8}\.\w+$/.test(path))) } }
  if (existsSync(join(dir, 'index.html'))) walk(dir)
  files.set(`/engine/${engine.id}.wasm`, asset(engine.body, 'application/wasm', true))
  files.set(`/engine/${engine.id}.json`, asset(Buffer.from(JSON.stringify(packed(engine.id, engine.body))), TYPES['.json']!, true))
  const page = files.get('/index.html') ?? null
  return {
    page, files,
    /** The programs an agent runs, packed by tools/pack.ts next to the site: where they are, until they have a name on npm. */
    packed: (kind: 'sdk' | 'cli' | 'mcp') => [...files.keys()].find((p) => p.startsWith('/pkg/') && p.endsWith(`-${kind}.tgz`)) ?? null,
    /** The scripts that stand in the page itself. The page may run these and no others. */
    inline: [...(page?.body.toString('utf8') ?? '').matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${sha(m[1]!, 'base64')}'`),
    find: (path: string) => (path === '/index.html' ? null : files.get(path) ?? null),
    /** A hashed file of the version before or after this one. Pages of both are open while two servers run. */
    async other(path: string): Promise<Asset | null> { if (!/^\/(assets|engine)\/[\w./-]+$/.test(path)) return null; const [a] = await db.query('select type, body from assets where path = $1', [path]); return a ? { type: a.type, body: Buffer.from(bytesOf(a.body)), br: null, gz: null, tag: `"${sha(path, 'hex').slice(0, 20)}"`, forever: true } : null },
    async keep() {
      const now = Math.floor(Date.now() / 1000)
      for (const [path, a] of files) if (a.forever) await db.query('insert into assets (path, type, body, at) values ($1, $2, $3, $4) on conflict (path) do update set at = excluded.at', [path, a.type, new Uint8Array(a.body), now])
      await db.query('delete from assets where at < $1', [now - 30 * 86_400])
    },
  }
}
export type Site = ReturnType<typeof site>
/** What a page of this site may load and talk to. Checks run as WebAssembly in a worker; wallets are extensions and need nothing here. */
export const policy = (inline: string[], connect: string[], https: boolean) => [`default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval' ${inline.join(' ')}`.trim(), `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob:`, `font-src 'self' data:`, `media-src 'self' blob:`, `connect-src ${["'self'", ...connect].join(' ')}`, `worker-src 'self' blob:`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, ...(https ? ['upgrade-insecure-requests'] : [])].join('; ')
