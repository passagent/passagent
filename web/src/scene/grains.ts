/** Where the grains go for each picture. Runs in a worker, or on the page itself where workers are not allowed. */
import { bitGrid, seeded, settle } from '../lib/figure'

export interface GrainJob { id: number; kind: 'figure' | 'pair' | 'bits' | 'loose' | 'rim'; digest: Uint8Array; count: number }

/** x, y and the light side of each grain. */
export function grains({ id, kind, digest, count }: GrainJob): Float32Array<ArrayBuffer> {
  const out = new Float32Array(count * 3)
  const put = (i: number, x: number, y: number, h: number) => { out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = h }
  const rnd = seeded(id + 11)
  if (kind === 'figure') {
    const heap = new Float32Array(count), xy = settle(digest, count, 3, 0.05, heap)
    for (let i = 0; i < count; i++) put(i, xy[i * 2]!, xy[i * 2 + 1]!, heap[i]!)
  } else if (kind === 'bits') {
    const xy = bitGrid(digest, count, 7)
    for (let i = 0; i < count; i++) put(i, xy[i * 2]!, xy[i * 2 + 1]!, rnd() * 0.6 - 0.1)
  } else if (kind === 'pair') {
    // The same figure on two plates: every grain has a twin at the same place on the other plate.
    const n = count >> 1, heap = new Float32Array(n), xy = settle(digest, n, 3, 0.04, heap)
    for (let i = 0; i < n; i++) for (const s of [0, 1]) put(i * 2 + s, xy[i * 2]! * 0.6 + (s ? 0.74 : -0.74), xy[i * 2 + 1]! * 0.6, heap[i]!)
  } else {
    // No figure. `loose` lies evenly, `rim` is pushed out to the edge and leaves the middle bare.
    for (let i = 0; i < count; i++) {
      const a = rnd() * 6.28318, r = kind === 'loose' || rnd() < 0.05 ? Math.sqrt(rnd()) * 0.985 : 0.985 - Math.pow(rnd(), 2.2) * 0.2
      put(i, r * Math.cos(a), r * Math.sin(a), rnd() * 0.8 - 0.55)
    }
  }
  return out
}
