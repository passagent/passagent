// So much per minute and address, and no more. Counted in this process; two servers during a deploy count for themselves.
import type { IncomingMessage } from 'node:http'

/** What one address may do: requests in a minute, and for uploads also bytes in ten minutes. */
export const RATES = { read: [600, 60], page: [90, 60], put: [90, 60], bytes: [96 * 1024 * 1024, 600], rpc: [400, 60] } as const
export type Kind = keyof typeof RATES
export class Limits {
  factor: number; seen = new Map<string, { left: number; at: number }>()
  constructor(factor = 1) { this.factor = factor }
  /** Seconds to wait, or 0 when it is allowed. */
  take(kind: Kind, who: string, cost = 1): number {
    const [most, secs] = RATES[kind], cap = most * this.factor, now = Date.now(), k = `${kind} ${who}`, b = this.seen.get(k) ?? { left: cap, at: now }
    b.left = Math.min(cap, b.left + ((now - b.at) / 1000) * (cap / secs)); b.at = now; this.seen.delete(k); this.seen.set(k, b)
    if (this.seen.size > 100_000) for (const old of this.seen.keys()) { if (this.seen.size <= 50_000) break; this.seen.delete(old) }
    if (b.left < cost) return Math.max(1, Math.ceil(((cost - b.left) * secs) / cap))
    b.left -= cost; return 0
  }
}
/** Who is asking. The header is believed only when the settings name it, and of a list only the entry that our own proxy wrote. An IPv6 visitor owns a whole /64. */
export function whoIs(req: IncomingMessage, header: string): string {
  const h = header ? req.headers[header] : undefined, ip = ((Array.isArray(h) ? h.at(-1) : h)?.split(',').at(-1)?.trim() || req.socket.remoteAddress || '?').replace(/^::ffff:/, '')
  if (!ip.includes(':')) return ip
  const [head = '', tail] = ip.split('::'), a = head.split(':').filter(Boolean), b = tail === undefined ? [] : tail.split(':').filter(Boolean)
  return [...a, ...(tail === undefined ? [] : Array(Math.max(0, 8 - a.length - b.length)).fill('0')), ...b].slice(0, 4).join(':')
}
