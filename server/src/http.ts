// The one door: the site, the API, the files, the stream and the way to the Solana node. Plain node:http, so that streams and shutdown are in our hands.
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http'
import type { Socket } from 'node:net'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import { packed } from 'escrow-sdk/bytes'
import type { Rpc } from 'escrow-sdk/rpc'
import { type Api, Refusal, eventFilter } from './api.ts'
import { MAX_BLOB, type Blobs } from './blobs.ts'
import type { Env } from './env.ts'
import type { Indexer } from './indexer.ts'
import type { Launch } from './launch.ts'
import { type Kind, Limits, whoIs } from './limits.ts'
import { MAX_QUESTION, NO_NODE, answer, questions } from './proxy.ts'
import { type Asset, type Site, policy } from './site.ts'
import type { Streams } from './stream.ts'

const br = promisify(brotliCompress), gz = promisify(gzip)
export interface Parts { env: Env; api: Api; blobs: Blobs; index: Indexer; launch: Launch; site: Site; streams: Streams; rpc: Rpc; ready: () => boolean; status: () => unknown; log: (s: string) => void }

/** The body, or a refusal as soon as it is known to be too long. */
async function read(req: IncomingMessage, most: number): Promise<Uint8Array> {
  const long = () => new Refusal(413, 'too_large', `At most ${most.toLocaleString('en-US')} bytes.`), parts: Buffer[] = []; let n = 0
  if (Number(req.headers['content-length'] ?? 0) > most) throw long()
  for await (const p of req) { n += (p as Buffer).length; if (n > most) throw long(); parts.push(p as Buffer) }
  return new Uint8Array(Buffer.concat(parts))
}
export function http(p: Parts) {
  const { env, api, blobs, site, streams } = p, limits = new Limits(env.rate), csp = policy(site.inline, env.connect, env.siteUrl.startsWith('https:')), sockets = new Set<Socket>(), open = new Set<ServerResponse>()
  let leaving = false
  /** The other form of the site's own name. Its pages are at one address, so that a browser keeps one wallet connection and one store for unfinished work. */
  const twin = /^https:\/\//.test(env.siteUrl) ? `www.${new URL(env.siteUrl).host}` : null
  const allow = (kind: Kind, who: string, cost = 1) => { const wait = limits.take(kind, who, cost); if (wait) throw new Refusal(429, 'rate_limited', `Too many requests. Try again in ${wait} s.`, wait) }

  async function json(req: IncomingMessage, res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) {
    let body: Buffer = Buffer.from(JSON.stringify(value)); const h: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', vary: 'accept-encoding', ...headers }, takes = String(req.headers['accept-encoding'] ?? '')
    if (body.length > 1400) { if (/\bbr\b/.test(takes)) { body = await br(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }); h['content-encoding'] = 'br' } else if (/\bgzip\b/.test(takes)) { body = await gz(body); h['content-encoding'] = 'gzip' } }
    if (res.destroyed) return
    res.writeHead(status, { ...h, 'content-length': String(body.length) }); res.end(req.method === 'HEAD' ? undefined : body)
  }
  function file(req: IncomingMessage, res: ServerResponse, a: Asset, page = false, status = 200) {
    const takes = String(req.headers['accept-encoding'] ?? ''), way = a.br && /\bbr\b/.test(takes) ? 'br' : a.gz && /\bgzip\b/.test(takes) ? 'gzip' : null, body = way === 'br' ? a.br! : way === 'gzip' ? a.gz! : a.body
    const h: Record<string, string> = { 'content-type': a.type, 'x-content-type-options': 'nosniff', vary: 'accept-encoding', etag: a.tag, 'cache-control': a.forever ? 'public, max-age=31536000, immutable' : 'no-cache', ...(way ? { 'content-encoding': way } : {}) }
    if (page) Object.assign(h, { 'content-security-policy': csp, 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()' })
    if (env.siteUrl.startsWith('https:')) h['strict-transport-security'] = 'max-age=31536000'
    if (status === 200 && req.headers['if-none-match'] === a.tag) { res.writeHead(304, h); res.end(); return }
    res.writeHead(status, { ...h, 'content-length': String(body.length) }); res.end(req.method === 'HEAD' ? undefined : body)
  }
  const OPEN = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'retry-after, content-length' }
  /** The four headers of section 11.1. A file somebody uploaded is never shown as a page of this site. */
  const FILE = { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=31536000, immutable' }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://here'), path = url.pathname, method = req.method ?? 'GET', get = method === 'GET' || method === 'HEAD', who = whoIs(req, env.proxyHeader)
    if (!path.startsWith('/api/') && path !== '/api') {
      if (!get) throw new Refusal(404, 'not_found', 'There is nothing here to write to.')
      if (twin && req.headers.host?.toLowerCase() === twin) { res.writeHead(301, { location: env.siteUrl + path + url.search, 'cache-control': 'public, max-age=3600' }); res.end(); return }
      let name = path; try { name = decodeURIComponent(path) } catch { /* taken as it is */ }
      const a = site.find(name) ?? (await site.other(name)); if (a) return file(req, res, a)
      // A path with an ending is a file, and this one is not there. Everything else is a page, which finds its way itself.
      if (/\.[a-z0-9]{1,12}$/i.test(name) || !site.page) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(site.page ? 'Not found' : 'The site is not built. Run npm run build.'); return }
      return file(req, res, site.page, true)
    }
    if (path === '/api/v1/rpc') {
      if (method !== 'POST') throw new Refusal(404, 'not_found', 'Send a question with POST.')
      // Asking for this type makes a browser check with us first when another site is behind the request, and we do not agree.
      if (!/^application\/json\b/.test(String(req.headers['content-type'] ?? ''))) throw new Refusal(400, 'bad_request', 'The content type has to be application/json.')
      allow('rpc', who)
      const q = questions(await read(req, MAX_QUESTION)); if (!q) throw new Refusal(400, 'bad_request', 'This is not a JSON-RPC question.')
      if (q.list.length > 1) allow('rpc', who, q.list.length - 1)
      const out = await Promise.all(q.list.map((x) => answer(p.rpc, x, () => p.index.hurry())))
      return json(req, res, out.every((x) => x.error?.code === NO_NODE) ? 503 : 200, q.batch ? out : out[0])
    }
    for (const [k, v] of Object.entries(OPEN)) res.setHeader(k, v)
    if (method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-methods': 'GET, HEAD, PUT, OPTIONS', 'access-control-allow-headers': 'content-type, last-event-id', 'access-control-max-age': '86400' }); res.end(); return }
    if (path === '/api/health' && get) { const ok = p.ready(); return json(req, res, ok ? 200 : 503, { ...api.health(), ...(ok ? {} : { ok: false }) }) }
    if (path === '/api/status' && get) { allow('read', who); return json(req, res, 200, p.status()) }
    if (path === '/api/v1/blobs' && method === 'PUT') {
      allow('put', who); const body = await read(req, MAX_BLOB); allow('bytes', who, body.length)
      const done = await blobs.put(body); if (!done) throw new Refusal(429, 'rate_limited', 'Too many files are waiting for a job right now. Try again in a few minutes.', 300)
      return json(req, res, 200, done)
    }
    const m = /^\/api\/v1\/blobs\/([0-9a-f]{64})$/.exec(path)
    if (m && get) {
      allow('read', who); const hash = m[1]!, none = new Refusal(404, 'not_found', 'There is no file with this hash here.')
      if (method === 'HEAD') { const len = await blobs.len(hash); if (len === null) throw none; res.writeHead(200, { ...FILE, 'content-length': String(len) }); res.end(); return }
      const body = await blobs.get(hash); if (!body) throw none
      // The same file as text, for a browser that holds back downloads. Its hash is compared like that of any other copy.
      if (url.searchParams.get('as') === 'json') return json(req, res, 200, packed(hash, body), { 'cache-control': FILE['cache-control'] })
      res.writeHead(200, { ...FILE, 'content-length': String(body.length) }); res.end(body); return
    }
    if (path === '/api/v1/webhooks' && method === 'POST') throw new Refusal(501, 'not_available', 'Webhooks come with a later version. Use /api/v1/stream.')
    if (path === '/api/v1/stream' && method === 'GET') {
      allow('read', who); if (leaving) throw new Refusal(503, 'not_ready', 'This server is about to stop. Try again.', 1)
      const filter = eventFilter(url.searchParams), after = String(req.headers['last-event-id'] ?? url.searchParams.get('lastEventId') ?? ''); if (after && !/^\d+:\d+:\d+$/.test(after)) throw new Refusal(400, 'bad_request', 'This is not the id of an event.')
      if (!streams.room(who)) throw new Refusal(429, 'rate_limited', 'Too many open streams.', 30)
      // The proxy in front must neither collect nor change what is sent.
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff' })
      streams.add(res, who, filter, after || null); return
    }
    const r = get ? api.find(path) : null; if (!r) throw new Refusal(404, 'not_found', 'There is no such route.')
    allow(r.kind, who)
    return json(req, res, 200, await r.answer(url.searchParams))
  }

  const server: Server = createServer((req, res) => {
    open.add(res); res.on('close', () => open.delete(res))
    if (leaving) res.setHeader('connection', 'close')
    route(req, res).catch(async (e) => {
      if (res.headersSent || res.destroyed) { res.destroy(); return }
      const r = e instanceof Refusal ? e : null; if (!r && !req.destroyed) p.log(`http: ${req.method} ${(req.url ?? '').split('?')[0]}: ${(e as Error).message}`)
      // What is left of a body that is too long is not read, so this connection cannot be used again.
      if (!req.complete) res.setHeader('connection', 'close')
      await json(req, res, r?.status ?? 503, { error: { code: r?.code ?? 'unavailable', text: r?.message ?? 'Something went wrong here. Try again in a moment.' } }, r?.wait ? { 'retry-after': String(r.wait) } : {})
    }).catch(() => res.destroy())
  })
  // Longer than the proxy in front keeps a connection open, so that it never sends a request into one that is just closing.
  server.keepAliveTimeout = 75_000; server.headersTimeout = 80_000; server.requestTimeout = 120_000
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  return {
    server, limits,
    listen: (port: number, host: string) => new Promise<number>((ok, no) => { server.once('error', no); server.listen(port, host, () => { const a = server.address(); ok(typeof a === 'object' && a ? a.port : port) }) }),
    /** From here on every answer closes its connection, and streams end. */
    leave() { leaving = true; for (const res of open) if (!res.headersSent) res.setHeader('connection', 'close'); streams.close() },
    /** Waits for the requests that are being answered, at most so long, and closes. */
    async close(most = 20_000) {
      const closed = new Promise<void>((ok) => server.close(() => ok())); server.closeIdleConnections()
      for (const t = Date.now(); open.size && Date.now() - t < most; ) await new Promise((ok) => setTimeout(ok, 25))
      server.closeIdleConnections(); setTimeout(() => sockets.forEach((s) => s.destroy()), 200).unref(); await closed
    },
  }
}
