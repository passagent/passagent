/** The programs, their constants and the addresses that follow from them. DESIGN.md sections 3, 4.1 and 6.1. */
import { getProgramDerivedAddress, type Address as KitAddress } from '@solana/kit'
import { key, u32, u64, utf8 } from './bytes.ts'
import type { Address } from './types.ts'

export const CORE = 'dnBRx7DEyqh3w7GMb6o4n49MaU8rKyBTNZH3bprnTdP'
export const STATE_VERIFIER = 'CWG9Asu1Y2MGXqhSn5EbwUBmeunVuhsvdrUosCG2HVr7'
export const REPLAY_VERIFIER = 'HYdGXAwsTcoX9qvHWpzC345SLaPAcqjkLj8wy6yFkHUu'

export const NATIVE_MINT = '11111111111111111111111111111111'
export const SYSTEM = '11111111111111111111111111111111'
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
export const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111'
export const SLOT_HASHES = 'SysvarS1otHashes111111111111111111111111111'
export const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111'

export const REVEAL_SLOTS = 400
export const MIN_DEADLINE_SECS = 600, MAX_DEADLINE_SECS = 7_776_000
export const MIN_VERDICT_TIMEOUT_SECS = 600, MAX_VERDICT_TIMEOUT_SECS = 604_800
/** After the programs stopped taking jobs: when none can be under way any more. */
export const CLOSING_SECS = MAX_DEADLINE_SECS + MAX_VERDICT_TIMEOUT_SECS
export const FORCE_EXPIRE_FACTOR = 2, HEAD_WAIT_SECS = 600
export const MAX_CHECK_DATA = 128, MAX_SERVICE_BPS = 500
export const MIN_COMMIT_DEPOSIT = 1_000_000n
export const ARTIFACT_GRACE_SECS = 300
/** What a job's verdict timeout has to leave after the challenge and the vote window of its pool. */
export const TIMEOUT_MARGIN_SECS = 600
export const SIZE = { config: 140, job: 576, submission: 368, pool: 208, runner: 192, attestation: 480, vote: 96, tokenAccount: 165 } as const

const derive = async (program: Address, seeds: (Uint8Array | string)[]): Promise<Address> =>
  (await getProgramDerivedAddress({ programAddress: program as KitAddress, seeds: seeds.map((s) => (typeof s === 'string' ? utf8(s) : s)) }))[0]

export const pda = {
  config: () => derive(CORE, ['config']),
  job: (poster: Address, nonce: bigint) => derive(CORE, ['job', key(poster), u64(nonce)]),
  submission: (job: Address, seq: number) => derive(CORE, ['sub', key(job), u32(seq)]),
  pool: (creator: Address, nonce: bigint) => derive(REPLAY_VERIFIER, ['pool', key(creator), u64(nonce)]),
  runner: (pool: Address, authority: Address) => derive(REPLAY_VERIFIER, ['runner', key(pool), key(authority)]),
  attestation: (submission: Address) => derive(REPLAY_VERIFIER, ['att', key(submission)]),
  vote: (attestation: Address, round: number, runner: Address) => derive(REPLAY_VERIFIER, ['vote', key(attestation), u32(round), key(runner)]),
  /** The associated token account of an owner. */
  tokens: (owner: Address, mint: Address, tokenProgram: Address) => derive(ATA_PROGRAM, [key(owner), key(tokenProgram), key(mint)]),
  programData: (program: Address) => derive(LOADER, [key(program)]),
}
