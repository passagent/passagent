/** Accounts of the programs, byte for byte as in DESIGN.md sections 4.1, 5, 6 and 6.1. */
import { Reader, concat, equal, hex, key, sha256, u32, u64, u8, unhex, utf8 } from './bytes.ts'
import { NATIVE_MINT, SIZE } from './programs.ts'
import type { Address, Hex32 } from './types.ts'

const tag = (name: string) => sha256(utf8(`account:${name}`)).slice(0, 8)
export const TAG = { config: tag('Config'), job: tag('Job'), submission: tag('Submission'), pool: tag('Pool'), runner: tag('Runner'), attestation: tag('Attestation'), vote: tag('Vote') }
export type AccountKind = keyof typeof TAG
export const kindOf = (data: Uint8Array): AccountKind | null => { for (const k of Object.keys(TAG) as AccountKind[]) if (data.length === SIZE[k] && equal(data.subarray(0, 8), TAG[k])) return k; return null }
const open = (kind: AccountKind, data: Uint8Array) => { if (data.length < SIZE[kind] || !equal(data.subarray(0, 8), TAG[kind])) throw new Error(`not a ${kind} account`); return new Reader(data, 8) }
/** 32 zero bytes stand for "none". They read as the address of native SOL. */
const orNull = (a: Address): Address | null => (a === NATIVE_MINT ? null : a)

export interface ConfigAccount { version: number; bump: number; authority: Address | null; serviceBps: number; serviceDest: Address; /** Since when no job can be posted. */ closedAt: number | null }
export function readConfig(data: Uint8Array): ConfigAccount { const r = open('config', data); return { version: r.u8(), bump: r.u8(), authority: orNull(r.key()), serviceBps: r.u16(), serviceDest: r.key(), closedAt: r.i64() || null } }

export const JOB_STATE = ['open', 'paid', 'refunded'] as const
export interface JobAccount {
  version: number; bump: number; state: number; verifierAbi: number; poster: Address; nonce: bigint; verifier: Address; rewardMint: Address; reward: bigint; serviceAmount: bigint; verifyPay: bigint; commitDeposit: bigint; bonus: bigint
  createdAt: number; createdSlot: bigint; deadline: number; verdictTimeoutSecs: number; maxArtifactLen: number; commitCount: number; headSeq: number; checkHash: Hex32; paramsHash: Hex32; metaHash: Hex32; parent: Address | null
  checkData: Uint8Array; winner: Address | null; winnerDigest: Hex32; paidAt: number; onlyWorker: Address | null; headSince: number
}
export function readJob(data: Uint8Array): JobAccount {
  const r = open('job', data), head = { version: r.u8(), bump: r.u8(), state: r.u8(), verifierAbi: r.u8(), poster: r.key(), nonce: r.u64(), verifier: r.key(), rewardMint: r.key(), reward: r.u64(), serviceAmount: r.u64(), verifyPay: r.u64(), commitDeposit: r.u64(), bonus: r.u64(),
    createdAt: r.i64(), createdSlot: r.u64(), deadline: r.i64(), verdictTimeoutSecs: r.u32(), maxArtifactLen: r.u32(), commitCount: r.u32(), headSeq: r.u32(), checkHash: r.h32(), paramsHash: r.h32(), metaHash: r.h32(), parent: orNull(r.key()) }
  const len = r.u8(), checkData = r.take(128).slice(0, len)
  return { ...head, checkData, winner: orNull(r.key()), winnerDigest: r.h32(), paidAt: r.i64(), onlyWorker: orNull(r.key()), headSince: r.i64() }
}

export const SUB_STATE = ['committed', 'revealed', 'passed', 'failed', 'abandoned', 'unjudged'] as const
export interface SubmissionAccount {
  version: number; bump: number; state: number; verdictStatus: number; job: Address; jobCreatedSlot: bigint; seq: number; worker: Address; commitment: Hex32; commitSlot: bigint; committedAt: number; deposit: bigint
  artifactHash: Hex32; artifactLen: number; seed: Hex32; revealedAt: number; reason: number; score: bigint; units: bigint; outputHash: Hex32; digest: Hex32; settledAt: number; payee: Address | null
}
export function readSubmission(data: Uint8Array): SubmissionAccount {
  const r = open('submission', data)
  return { version: r.u8(), bump: r.u8(), state: r.u8(), verdictStatus: r.u8(), job: r.key(), jobCreatedSlot: r.u64(), seq: r.u32(), worker: r.key(), commitment: r.h32(), commitSlot: r.u64(), committedAt: r.i64(), deposit: r.u64(),
    artifactHash: r.h32(), artifactLen: r.u32(), seed: r.h32(), revealedAt: r.i64(), reason: r.u16(), score: r.u64(), units: r.u64(), outputHash: r.h32(), digest: r.h32(), settledAt: r.i64(), payee: orNull(r.key()) }
}

export interface PoolAccount { version: number; bump: number; slashToPartyBps: number; creator: Address; nonce: bigint; bondMint: Address; lockAmount: bigint; challengeSecs: number; voteSecs: number; unbondDelaySecs: number; quorumWeight: bigint; maxFuel: bigint; engineId: Hex32; createdAt: number }
export function readPool(data: Uint8Array): PoolAccount {
  const r = open('pool', data)
  return { version: r.u8(), bump: r.u8(), slashToPartyBps: r.u16(), creator: r.key(), nonce: r.u64(), bondMint: r.key(), lockAmount: r.u64(), challengeSecs: r.u32(), voteSecs: r.u32(), unbondDelaySecs: r.u32(), quorumWeight: r.u64(), maxFuel: r.u64(), engineId: r.h32(), createdAt: r.i64() }
}

export interface RunnerAccount { version: number; bump: number; pool: Address; authority: Address; bonded: bigint; locked: bigint; unbonding: bigint; unbondAt: number; verdicts: bigint; challenges: number; votes: number; disputesWon: number; disputesLost: number; slashed: bigint; lastActive: number }
export function readRunner(data: Uint8Array): RunnerAccount {
  const r = open('runner', data), version = r.u8(), bump = r.u8(); r.skip(2)
  return { version, bump, pool: r.key(), authority: r.key(), bonded: r.u64(), locked: r.u64(), unbonding: r.u64(), unbondAt: r.i64(), verdicts: r.u64(), challenges: r.u32(), votes: r.u32(), disputesWon: r.u32(), disputesLost: r.u32(), slashed: r.u64(), lastActive: r.i64() }
}

/** `runner` is the runner account, not its authority. */
export interface Claim { runner: Address; status: number; reason: number; score: bigint; units: bigint; outputHash: Hex32; digest: Hex32; at: number }
const claim = (r: Reader): Claim => ({ runner: r.key(), status: r.u8(), reason: r.u16(), score: r.u64(), units: r.u64(), outputHash: r.h32(), digest: r.h32(), at: r.i64() })
export const ATT = { none: 0, proposed: 1, challenged: 2, final: 3 } as const
export const SIDE = { proposed: 1, challenge: 2, neither: 3 } as const
export interface AttestationAccount {
  version: number; bump: number; state: number; outcome: number; submission: Address; job: Address; pool: Address; rentPayer: Address; round: number; proposed: Claim; challenge: Claim; challengeEndsAt: number; voteEndsAt: number
  votesProposed: bigint; votesChallenge: bigint; votesNeither: bigint; voters: number; votesSettled: number; finalSide: number; locksReleased: number; slashPot: bigint; winningWeight: bigint; submissionCommitSlot: bigint
}
export function readAttestation(data: Uint8Array): AttestationAccount {
  const r = open('attestation', data)
  return { version: r.u8(), bump: r.u8(), state: r.u8(), outcome: r.u8(), submission: r.key(), job: r.key(), pool: r.key(), rentPayer: r.key(), round: r.u32(), proposed: claim(r), challenge: claim(r), challengeEndsAt: r.i64(), voteEndsAt: r.i64(),
    votesProposed: r.u64(), votesChallenge: r.u64(), votesNeither: r.u64(), voters: r.u32(), votesSettled: r.u32(), finalSide: r.u8(), locksReleased: r.u8(), slashPot: r.u64(), winningWeight: r.u64(), submissionCommitSlot: r.u64() }
}

export interface VoteAccount { version: number; bump: number; side: number; attestation: Address; runner: Address; round: number; weight: bigint }
export function readVote(data: Uint8Array): VoteAccount {
  const r = open('vote', data), version = r.u8(), bump = r.u8(), side = r.u8(); r.skip(1)
  return { version, bump, side, attestation: r.key(), runner: r.key(), round: r.u32(), weight: r.u64() }
}

/* What a job stores for its verifier. */

/** 45 bytes: which pool judges, and the most fuel a run may use. */
export const packReplayCheck = (c: { pool: Address; fuelLimit: bigint }) => concat(u8(1), key(c.pool), u64(c.fuelLimit), new Uint8Array(4))
export function readReplayCheck(d: Uint8Array): { pool: Address; fuelLimit: bigint } | null { if (d.length !== 45 || d[0] !== 1) return null; const r = new Reader(d, 1); return { pool: r.key(), fuelLimit: r.u64() } }

export const STATE_MODES = ['data', 'lamports', 'closed'] as const, STATE_OPS = ['eq', 'ne', 'ge', 'le'] as const
/** `value` is hex of `len` bytes, the lowest first. */
export interface StateCondition { target: Address; owner: Address | null; mode: number; offset: number; len: number; op: number; value: Hex32 }
/** 104 bytes: the condition on one account. */
export function packStateCheck(c: StateCondition): Uint8Array {
  const value = new Uint8Array(32); value.set(unhex(c.value).slice(0, 32))
  return concat(u8(1), key(c.target), key(c.owner ?? NATIVE_MINT), u8(c.mode), u32(c.offset), u8(c.len), u8(c.op), value)
}
export function readStateCheck(d: Uint8Array): StateCondition | null {
  if (d.length !== 104 || d[0] !== 1) return null
  const r = new Reader(d, 1), target = r.key(), owner = orNull(r.key()), mode = r.u8(), offset = r.u32(), len = r.u8(), op = r.u8()
  return { target, owner, mode, offset, len, op, value: hex(r.take(32).slice(0, len)) }
}

/** The fields of a token account and a mint that this package needs. */
export interface TokenAccount { mint: Address; owner: Address; amount: bigint; frozen: boolean }
export function readTokenAccount(d: Uint8Array): TokenAccount | null { if (d.length < 165) return null; const r = new Reader(d); const mint = r.key(), owner = r.key(), amount = r.u64(); return d[108] === 0 ? null : { mint, owner, amount, frozen: d[108] === 2 } }
