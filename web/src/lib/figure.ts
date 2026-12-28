/**
 * A digest drawn as sand on a vibrating plate.
 *
 * Sand on a round plate gathers where the plate stands still. For a plate held in the middle those lines are the zeros of
 *   f(r, a) = Jn(k1 r) cos(n a) + w Jm(k2 r) cos(m a + p)
 * The parameters come from the first eight bytes of the digest, so the same digest gives the same figure on every machine.
 * The figure is for the eye. The proof is the 32 bytes themselves: two digests can share a figure, two figures cannot share a digest.
 *
 * Pure functions, no DOM. Shared by the landing scene, its worker and the small still pictures in the app.
 */
export type Digest = Uint8Array

export interface PlateMode { n: number; m: number; k1: number; k2: number; w: number; p: number; turn: number }

export function modeOf(d: Digest): PlateMode {
  const b = (i: number) => d[i] ?? 0
  const n = 3 + (b(0) % 5)
  const m = [0, 2 * n, 0, 2 * n, n][b(1) % 5]!
  return {
    n, m,
    k1: n + 6 + (b(2) / 255) * 8,
    k2: 6 + (b(3) / 255) * 10 + m * 0.75,
    w: 0.55 + (b(4) / 255) * 0.9,
    // two waves of the same order only make a plain wheel unless one is turned against the other
    p: m === n ? Math.PI / 2 : b(5) % 2 ? Math.PI : 0,
    turn: ((b(6) * 256 + b(7)) / 65536) * Math.PI * 2,
  }
}

const TABLE = 768
/** Bessel Jn(k r) for r in 0..1, scaled to a peak of 1, with its slope. */
function radial(n: number, k: number): { v: Float32Array; s: Float32Array } {
  const v = new Float32Array(TABLE + 2), s = new Float32Array(TABLE + 2)
  const steps = 72
  let peak = 1e-6
  for (let i = 0; i < TABLE + 2; i++) {
    const x = (k * i) / TABLE
    let sum = 0
    for (let j = 0; j < steps; j++) {
      const t = (Math.PI * (j + 0.5)) / steps
      sum += Math.cos(n * t - x * Math.sin(t))
    }
    v[i] = sum / steps
    peak = Math.max(peak, Math.abs(v[i]!))
  }
  for (let i = 0; i < TABLE + 2; i++) v[i]! /= peak
  for (let i = 0; i < TABLE + 2; i++) s[i] = ((v[Math.min(i + 1, TABLE + 1)]! - v[Math.max(i - 1, 0)]!) * TABLE) / 2
  return { v, s }
}

/** Small seeded generator, so a still picture is identical each time it is drawn. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Where `count` grains come to rest, as x, y pairs inside the unit circle.
 * `heap` receives, per grain, which side of its ridge it lies on as seen from the light: -1 in shadow, 1 lit.
 */
export function settle(d: Digest, count: number, seed = 1, loose = 0.07, heap?: Float32Array): Float32Array {
  const q = modeOf(d), A = radial(q.n, q.k1), B = radial(q.m, q.k2), rnd = seeded(seed)
  const out = new Float32Array(count * 2)
  for (let i = 0; i < count; i++) {
    let r = Math.sqrt(rnd()) * 0.985, a = rnd() * Math.PI * 2
    if (rnd() > loose) {
      for (let step = 0; step < 9; step++) {
        const x = r * TABLE, j = Math.min(x | 0, TABLE), t = x - j
        const ra = A.v[j]! + (A.v[j + 1]! - A.v[j]!) * t, rb = B.v[j]! + (B.v[j + 1]! - B.v[j]!) * t
        const ca = Math.cos(q.n * a), sa = Math.sin(q.n * a), cb = Math.cos(q.m * a + q.p), sb = Math.sin(q.m * a + q.p)
        const f = ra * ca + q.w * rb * cb
        const fr = A.s[j]! * ca + q.w * B.s[j]! * cb
        const fa = (-q.n * ra * sa - q.w * q.m * rb * sb) / Math.max(r, 0.02)
        const g = fr * fr + fa * fa + 1.6
        let mv = f / g
        const lim = 0.05 / Math.max(1e-6, Math.hypot(fr, fa))
        mv = Math.max(-lim, Math.min(lim, mv))
        r -= mv * fr
        a -= (mv * fa) / Math.max(r, 0.02)
        if (r < 0) { r = -r; a += Math.PI }
        if (r > 0.985) r = 0.985 - rnd() * 0.01
      }
    }
    const wide = (rnd() + rnd() - 1) * 0.017, dir = rnd() * Math.PI * 2, th = a + q.turn
    const dx = wide * Math.cos(dir), dy = wide * Math.sin(dir)
    out[i * 2] = r * Math.cos(th) + dx
    out[i * 2 + 1] = r * Math.sin(th) + dy
    if (heap) heap[i] = Math.max(-1, Math.min(1, (dy * 0.8 - dx * 0.6) * 130))
  }
  return out
}

/** The digest as 256 cells, 32 columns of 8 bits, filled where the bit is 1. */
export function bitGrid(d: Digest, count: number, seed = 1, w = 1.9, h = 0.52): Float32Array {
  const on: number[] = []
  for (let c = 0; c < 32; c++) for (let b = 0; b < 8; b++) if (((d[c] ?? 0) >> (7 - b)) & 1) on.push(c * 8 + b)
  const rnd = seeded(seed), out = new Float32Array(count * 2), cw = w / 32, ch = h / 8
  for (let i = 0; i < count; i++) {
    const cell = on.length ? on[(rnd() * on.length) | 0]! : 0
    out[i * 2] = -w / 2 + cw * (((cell / 8) | 0) + 0.12 + rnd() * 0.76)
    out[i * 2 + 1] = h / 2 - ch * ((cell % 8) + 0.12 + rnd() * 0.76)
  }
  return out
}

export function hexToBytes(hex: string): Digest {
  const h = hex.replace(/^0x/, ''), o = new Uint8Array(h.length >> 1)
  for (let i = 0; i < o.length; i++) o[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16)
  return o
}
export const bytesToHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

export async function sha256(data: Uint8Array | string): Promise<Digest> {
  const d = typeof data === 'string' ? new TextEncoder().encode(data) : data
  return new Uint8Array(await crypto.subtle.digest('SHA-256', d as BufferSource))
}
