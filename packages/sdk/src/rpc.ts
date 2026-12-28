/** Questions to a Solana node over JSON-RPC. Several addresses can be given; the next one is asked when one does not answer. */
import { unbase64 } from './bytes.ts'
import type { Address } from './types.ts'

/** The node answered and said no. `data` holds what it says about it, for example the logs of a simulation. */
export class RpcError extends Error { code: number; data: any; constructor(code: number, message: string, data?: any) { super(message); this.code = code; this.data = data } }
/** No node answered. */
export class RpcDown extends Error {}
export type Rpc = <T = any>(method: string, params?: unknown[]) => Promise<T>

/** What a node says that is behind, or that has a limit of its own. Not the last word on the question. */
const SOFT = [-32005, -32004, -32014, -32016, 429]
/** The public nodes of the Solana Foundation take only so many of these questions from one address in ten seconds (10, 20 or 50, measured on
 *  2026-12-28), and count the ones they refuse as well. So they are asked this many at once and then this many a second, which stays below that.
 *  An address that ends in `#paced` is treated like them. */
const PUBLIC = /^https:\/\/api\.(mainnet-beta|devnet|testnet)\.solana\.com\b|#paced$/
const PACE: Record<string, [atOnce: number, perSecond: number]> = { getTransaction: [3, 0.6], getProgramAccounts: [3, 0.6], getSignaturesForAddress: [3, 0.6], sendTransaction: [8, 1.2], getMultipleAccounts: [20, 3] }
/** What is known of a question at a node, for everybody in this process: the limits are per address on the network. */
interface Line { left: number; at: number; rest: number; closed: number }
const lines = new Map<string, Line>()
const lineOf = (url: string, method: string): Line => { const k = `${method} ${url}`; let l = lines.get(k); if (!l) lines.set(k, (l = { left: PACE[method]?.[0] ?? 0, at: Date.now(), rest: 0, closed: 0 })); return l }
/** A refusal has two reasons. Either we asked too often: then the node says how long to stay away, and what comes before that counts against us. Or
 *  the node is busy with others, which shows in what it says is left for us: then the next second may do. */
const crowded = (h: Headers) => { const left = ['method', 'rps', 'conn', 'connrate'].map((k) => h.get(`x-ratelimit-${k}-remaining`)); return left[0] != null && left.every((v) => v == null || Number(v) > 0) }
/** Takes a place in the line. Returns 0, or the milliseconds until there may be one. */
function place(url: string, method: string, l: Line): number {
  const now = Date.now(); if (l.rest > now) return l.rest - now
  const pace = PUBLIC.test(url) ? PACE[method] : undefined; if (!pace) return 0
  l.left = Math.min(pace[0], l.left + ((now - l.at) / 1000) * pace[1]); l.at = now
  if (l.left < 1) return Math.ceil(((1 - l.left) / pace[1]) * 1000) + 5
  l.left--; return 0
}
/** `patienceMs`: how long, in all, to wait for nodes that say they are asked too often. Public ones ask for ten seconds. */
export interface RpcOptions { timeoutMs?: number; fetch?: typeof fetch; headers?: Record<string, string>; patienceMs?: number }
export function createRpc(urls: string | string[], o: RpcOptions = {}): Rpc {
  const all = [urls].flat().filter(Boolean), ask = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a)), patience = o.patienceMs ?? 12_000; let id = 0
  if (!all.length) throw new Error('no RPC address')
  return async (method, params = []) => {
    let last = 'no answer', soft: RpcError | null = null
    for (let round = 0, waited = 0; ; round++) {
      // Some nodes do not serve every question. Where another one may, they are left alone with it for ten minutes.
      const open = all.filter((u) => lineOf(u, method).closed < Date.now()), list = open.length ? open : all
      /** The shortest time after which one of them wants to be asked again. */
      let later = Infinity, refused = 0
      for (const url of list) {
        const line = lineOf(url, method), busy = place(url, method, line)
        if (busy) { last = 'asked too often'; later = Math.min(later, busy); continue }
        const rest = (ms: number) => { line.rest = Date.now() + ms; later = Math.min(later, ms) }
        try {
          const res = await ask(url, { method: 'POST', headers: { 'content-type': 'application/json', ...o.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(o.timeoutMs ?? 15_000) })
          if (res.status === 429) { last = 'HTTP 429'; const s = Number(res.headers.get('retry-after')); rest(crowded(res.headers) ? 1000 : s > 0 ? s * 1000 + 250 : 1000 * 2 ** Math.min(round, 3)); /* read to its end, so that the connection is not opened again for the next question */ await res.arrayBuffer().catch(() => {}); continue }
          if (res.status >= 500) { last = `HTTP ${res.status}`; continue }
          const shut = res.status === 401 || res.status === 403, j = await (shut ? res.json().catch(() => ({})) : res.json()) as { result?: any; error?: { code: number; message: string; data?: any } }
          // Lists of accounts are the question nodes turn down most, each with a code of its own: a filter is missing, a token is, an index is not there. Ours
          // are well formed, so a no is about the node.
          if (shut || j.error?.code === -32601 || (j.error && method === 'getProgramAccounts' && !SOFT.includes(j.error.code))) { refused++; line.closed = Date.now() + 600_000; last = `HTTP ${res.status}`; soft = new RpcError(j.error?.code ?? -32601, j.error?.message ?? `this node does not answer ${method} (HTTP ${res.status})`, j.error?.data); continue }
          if (j.error && SOFT.includes(j.error.code)) { soft = new RpcError(j.error.code, j.error.message, j.error.data); if (j.error.code === 429) rest(1000 * 2 ** Math.min(round, 3)); continue }
          if (j.error) throw new RpcError(j.error.code, j.error.message, j.error.data)
          return j.result
        } catch (e) { if (e instanceof RpcError) throw e; last = (e as Error).name === 'TimeoutError' ? 'timeout' : 'no connection' }
      }
      if (refused === all.length) break
      const pause = later < Infinity ? later : 700
      if (later < Infinity ? waited + pause > patience : round > 0) break
      if (later < Infinity || all.length === 1) { await new Promise((r) => setTimeout(r, pause)); waited += pause }
    }
    throw soft ?? new RpcDown(`${method}: ${last}`)
  }
}

export interface ChainAccount { address: Address; owner: Address; lamports: bigint; data: Uint8Array; executable: boolean }
const parse = (address: Address, a: any): ChainAccount | null => (a ? { address, owner: a.owner, lamports: BigInt(a.lamports), data: unbase64(a.data[0]), executable: a.executable } : null)
export type Commitment = 'processed' | 'confirmed' | 'finalized'

export async function getAccount(rpc: Rpc, address: Address, commitment: Commitment = 'confirmed'): Promise<ChainAccount | null> { return parse(address, (await rpc('getAccountInfo', [address, { encoding: 'base64', commitment }]))?.value) }
/** In the order asked, null where there is no account. */
export async function getAccounts(rpc: Rpc, addresses: Address[], commitment: Commitment = 'confirmed'): Promise<{ slot: number; accounts: (ChainAccount | null)[] }> {
  const accounts: (ChainAccount | null)[] = []; let slot = 0
  for (let i = 0; i < addresses.length; i += 100) {
    const part = addresses.slice(i, i + 100), r = await rpc('getMultipleAccounts', [part, { encoding: 'base64', commitment }])
    slot = r.context.slot; part.forEach((a, k) => accounts.push(parse(a, r.value[k])))
  }
  return { slot, accounts }
}
export async function getProgramAccounts(rpc: Rpc, program: Address, filters: unknown[] = [], commitment: Commitment = 'confirmed'): Promise<{ slot: number; accounts: ChainAccount[] }> {
  const r = await rpc('getProgramAccounts', [program, { encoding: 'base64', commitment, withContext: true, filters }])
  return { slot: r.context.slot, accounts: r.value.map((x: any) => parse(x.pubkey, x.account)!) }
}
