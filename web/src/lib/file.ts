/** Files a visitor picks. They are read here and nowhere else, so every place has the same limit and the same words. */
import { toast } from '../ui/toast'

export const sizeText = (n: number) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1).replace('.0', '')} MB`)
const names = new WeakMap<Uint8Array, string>()
/** The name a picked file had. Forms carry bytes only. */
export const nameOf = (b: Uint8Array) => names.get(b) ?? 'your file'
/** How many bytes a base64 text stands for. */
export const sizeOf64 = (s: string) => Math.floor((s.replace(/=+$/, '').length * 3) / 4)
/** The bytes, or null when the file is too large or cannot be read. The visitor is told why. */
export async function readFile(x: File, max?: number | null): Promise<Uint8Array | null> {
  if (max && x.size > max) {
    const same = sizeText(x.size) === sizeText(max), say = (n: number) => (same ? `${n.toLocaleString('en-US')} bytes` : sizeText(n))
    toast(`${x.name} has ${say(x.size)}. The limit is ${say(max)}.`, true); return null
  }
  try { const b = new Uint8Array(await x.arrayBuffer()); names.set(b, x.name); return b } catch { toast(`${x.name} could not be read.`, true); return null }
}
const ids = new WeakMap<object, number>()
let n = 0
/** A short text that changes when the values change. A file counts as one thing, so its bytes are never written out. */
export const keyOf = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => { if (!(x instanceof Uint8Array)) return x; if (!ids.has(x)) ids.set(x, ++n); return `file ${ids.get(x)}` })
