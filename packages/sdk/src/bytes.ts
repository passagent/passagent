/** Bytes, numbers and text, in the forms the chain and the interface use. Integers are little endian. */
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'
import { getAddressDecoder, getAddressEncoder, getBase58Decoder, getBase58Encoder, type Address as KitAddress } from '@solana/kit'
import type { Address, Hex32 } from './types.ts'

const enc = new TextEncoder()
export const utf8 = (s: string) => enc.encode(s)
/** Text of the bytes when they are valid UTF-8, else null. */
export const text = (b: Uint8Array): string | null => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b) } catch { return null } }

export const sha256 = (b: Uint8Array): Uint8Array => nobleSha256(b)
export const hex = (b: Uint8Array): Hex32 => { let s = ''; for (const x of b) s += x.toString(16).padStart(2, '0'); return s }
export function unhex(s: string): Uint8Array {
  const h = s.startsWith('0x') || s.startsWith('0X') ? s.slice(2) : s
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('not hex')
  const o = new Uint8Array(h.length / 2)
  for (let i = 0; i < o.length; i++) o[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16)
  return o
}
export const hashOf = (b: Uint8Array | string): Hex32 => hex(sha256(typeof b === 'string' ? utf8(b) : b))
export const EMPTY_HASH: Hex32 = hashOf('')
export const ZERO_HASH: Hex32 = '0'.repeat(64)

export function concat(...parts: Uint8Array[]): Uint8Array {
  const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) { o.set(p, i); i += p.length }
  return o
}
export const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

export function le(v: bigint | number, size: number): Uint8Array {
  let x = BigInt.asUintN(8 * size, BigInt(v))
  const o = new Uint8Array(size)
  for (let i = 0; i < size; i++) { o[i] = Number(x & 255n); x >>= 8n }
  return o
}
export const u8 = (v: number) => le(v, 1), u16 = (v: number) => le(v, 2), u32 = (v: number) => le(v, 4), u64 = (v: bigint | string | number) => le(BigInt(v), 8), i64 = (v: bigint | number) => le(v, 8)
/** Borsh: a length as u32, then the bytes. */
export const vec = (b: Uint8Array) => concat(u32(b.length), b)
export const unle = (b: Uint8Array): bigint => { let v = 0n; for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!); return v }

const addrEnc = getAddressEncoder(), addrDec = getAddressDecoder(), b58Enc = getBase58Encoder(), b58Dec = getBase58Decoder()
export const key = (a: Address): Uint8Array => new Uint8Array(addrEnc.encode(a as KitAddress))
export const address = (b: Uint8Array): Address => addrDec.decode(b)
export const base58 = (b: Uint8Array): string => b58Dec.decode(b)
export const unbase58 = (s: string): Uint8Array => new Uint8Array(b58Enc.encode(s))
export const isAddress = (s: unknown): s is Address => { if (typeof s !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false; try { return unbase58(s).length === 32 } catch { return false } }

export function base64(b: Uint8Array): string { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s) }
/** A file packed into JSON, `{ "hash", "len", "base64" }`, back to its bytes. Null when it is something else. Whoever asks compares the hash. */
export function unpack(b: Uint8Array): Uint8Array | null { try { const v = JSON.parse(text(b) ?? '') as { base64?: unknown }; return typeof v.base64 === 'string' ? unbase64(v.base64) : null } catch { return null } }
export const packed = (hash: Hex32, b: Uint8Array) => ({ hash, len: b.length, base64: base64(b) })
export function unbase64(s: string): Uint8Array { const t = atob(s), o = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) o[i] = t.charCodeAt(i); return o }

/** Reads a packed structure from front to back. */
export class Reader {
  at: number
  b: Uint8Array
  constructor(b: Uint8Array, at = 0) { this.b = b; this.at = at }
  take(n: number): Uint8Array { if (this.at + n > this.b.length) throw new Error('data too short'); const x = this.b.slice(this.at, this.at + n); this.at += n; return x }
  skip(n: number): this { this.at += n; return this }
  u8(): number { return this.take(1)[0]! }
  u16(): number { return Number(unle(this.take(2))) }
  u32(): number { return Number(unle(this.take(4))) }
  u64(): bigint { return unle(this.take(8)) }
  i64(): number { return Number(BigInt.asIntN(64, unle(this.take(8)))) }
  key(): Address { return address(this.take(32)) }
  h32(): Hex32 { return hex(this.take(32)) }
  vec(): Uint8Array { return this.take(this.u32()) }
}
