import type { Submission } from '../adapter/types'

/** Times are whole seconds since 1970, as in the interface. */
const M = 60, H = 3600, D = 86400
export const nowS = () => Math.floor(Date.now() / 1000)
export const ago = (t: number, n = nowS()) => { const d = Math.max(0, n - t); return d < M ? 'just now' : d < H ? `${Math.floor(d / M)} min ago` : d < 2 * D ? `${Math.floor(d / H)} h ago` : `${Math.floor(d / D)} days ago` }
/** A length of time in its largest fitting unit. */
export const span = (d: number) => (d < 2 * M ? `${Math.max(0, Math.round(d))} s` : d < 2 * H ? `${Math.round(d / M)} min` : d < 2 * D ? `${Math.round(d / H)} h` : `${Math.round(d / D)} days`)
export const left = (t: number, n = nowS()) => (t <= n ? 'Deadline passed' : `${span(t - n)} left`)
export const stamp = (t: number) => new Date(t * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
/** When the time to show a piece of work ends. An estimate: the chain counts slots, not seconds. */
export const revealEnds = (s: Pick<Submission, 'committedAt' | 'commitSlot' | 'revealBySlot'>, msPerSlot: number) => s.committedAt + ((s.revealBySlot - s.commitSlot) * msPerSlot) / 1000
