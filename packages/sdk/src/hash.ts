/** The hashed messages of DESIGN.md section 4.2. The programs and the engine build the same bytes. */
import { concat, hex, key, sha256, u16, u32, u64, u8, unhex, utf8 } from './bytes.ts'
import type { Address, Hex32 } from './types.ts'

export const commitment = (c: { job: Address; worker: Address; artifactHash: Hex32; artifactLen: number; salt: Uint8Array }): Hex32 =>
  hex(sha256(concat(utf8('commit.v1'), key(c.job), key(c.worker), unhex(c.artifactHash), u32(c.artifactLen), c.salt)))
export const seedOf = (slotHash: Uint8Array, submission: Address): Hex32 => hex(sha256(concat(utf8('seed.v1'), slotHash, key(submission))))
export const inputHash = (paramsHash: Hex32, artifactHash: Hex32, seed: Hex32): Hex32 => hex(sha256(concat(utf8('input.v1'), unhex(paramsHash), unhex(artifactHash), unhex(seed))))
/** What a verdict says, as numbers. status: 1 pass, 2 fail. */
export interface Claimed { status: number; reason: number; score: bigint; units: bigint; outputHash: Hex32 }
export const digestOf = (checkHash: Hex32, input: Hex32, v: Claimed): Hex32 =>
  hex(sha256(concat(utf8('verdict.v1'), unhex(checkHash), unhex(input), u8(v.status), u16(v.reason), u64(v.score), u64(v.units), unhex(v.outputHash))))
