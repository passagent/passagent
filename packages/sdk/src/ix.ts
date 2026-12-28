/** Instructions of the three programs. An account that is not needed is passed as the program's own address, which Anchor reads as "none". */
import { concat, i64, key, sha256, u16, u32, u64, u8, unhex, utf8, vec } from './bytes.ts'
import type { Claimed } from './hash.ts'
import { ATA_PROGRAM, COMPUTE_BUDGET, CORE, NATIVE_MINT, REPLAY_VERIFIER, SLOT_HASHES, SYSTEM, pda } from './programs.ts'
import type { Address, Hex32, Instruction } from './types.ts'

export const discriminator = (name: string) => sha256(utf8(`global:${name}`)).slice(0, 8)
type Meta = Instruction['accounts'][number]
const r = (address: Address): Meta => ({ address, signer: false, writable: false }), w = (address: Address): Meta => ({ address, signer: false, writable: true }), s = (address: Address): Meta => ({ address, signer: true, writable: false }), sw = (address: Address): Meta => ({ address, signer: true, writable: true })
const ix = (programId: Address, name: string, args: Uint8Array, accounts: Meta[]): Instruction => ({ programId, accounts, data: concat(discriminator(name), args) })
const none = new Uint8Array(0)

/** A mint and the token program it belongs to. Null stands for SOL. */
export type Coin = { mint: Address; program: Address } | null
const gone = (program: Address, n: number) => Array.from({ length: n }, () => r(program))

/* ---- core ---- */

export async function initialize(a: { payer: Address; serviceDest: Address; serviceBps: number; authority: Address | null }) {
  return ix(CORE, 'initialize', concat(u16(a.serviceBps), key(a.serviceDest), key(a.authority ?? NATIVE_MINT)), [sw(a.payer), s(a.serviceDest), w(await pda.config()), r(CORE), r(await pda.programData(CORE)), r(SYSTEM)])
}
export async function setConfig(a: { authority: Address; serviceBps?: number; serviceDest?: Address; newAuthority?: Address | null }) {
  const opt = (b: Uint8Array | undefined) => (b ? concat(u8(1), b) : u8(0))
  return ix(CORE, 'set_config', concat(opt(a.serviceBps === undefined ? undefined : u16(a.serviceBps)), opt(a.serviceDest ? key(a.serviceDest) : undefined), opt(a.newAuthority === undefined ? undefined : key(a.newAuthority ?? NATIVE_MINT))), [s(a.authority), w(await pda.config()), a.serviceDest ? s(a.serviceDest) : r(CORE)])
}
/** Stops new jobs, or lets them in again. `authority` is whoever can change the core. */
export const setClosed = async (a: { authority: Address; closed: boolean }) => ix(CORE, 'set_closed', u8(a.closed ? 1 : 0), [s(a.authority), w(await pda.config()), r(await pda.programData(CORE))])
export interface CreateJobArgs {
  poster: Address; nonce: bigint; reward: bigint; verifyPay: bigint; commitDeposit: bigint; deadline: number; verdictTimeoutSecs: number; maxArtifactLen: number
  checkHash: Hex32; paramsHash: Hex32; metaHash: Hex32; parent: Address | null; onlyWorker: Address | null; checkData: Uint8Array; verifier: Address; coin: Coin
}
export async function createJob(a: CreateJobArgs) {
  const job = await pda.job(a.poster, a.nonce), c = a.coin
  return ix(CORE, 'create_job', concat(u64(a.nonce), u64(a.reward), u64(a.verifyPay), u64(a.commitDeposit), i64(a.deadline), u32(a.verdictTimeoutSecs), u32(a.maxArtifactLen), unhex(a.checkHash), unhex(a.paramsHash), unhex(a.metaHash), key(a.parent ?? NATIVE_MINT), key(a.onlyWorker ?? NATIVE_MINT), vec(a.checkData)), [
    sw(a.poster), r(await pda.config()), w(job), r(a.verifier), r(await pda.programData(a.verifier)), r(await pda.programData(CORE)), r(SYSTEM),
    ...(c ? [r(c.mint), w(await pda.tokens(job, c.mint, c.program)), w(await pda.tokens(a.poster, c.mint, c.program)), r(c.program), r(ATA_PROGRAM)] : gone(CORE, 5)),
  ])
}
export const commit = async (a: { worker: Address; job: Address; seq: number; commitment: Hex32 }) => ix(CORE, 'commit', unhex(a.commitment), [sw(a.worker), w(a.job), w(await pda.submission(a.job, a.seq)), r(SYSTEM)])
export const reveal = (a: { worker: Address; job: Address; submission: Address; artifactHash: Hex32; artifactLen: number; salt: Uint8Array }) => ix(CORE, 'reveal', concat(unhex(a.artifactHash), u32(a.artifactLen), a.salt), [s(a.worker), r(a.job), w(a.submission), r(SLOT_HASHES)])
export interface JudgeArgs { caller: Address; job: Address; submission: Address; worker: Address; poster: Address; verifier: Address; serviceDest: Address; /** Null when the verdict names nobody. */ payee: Address | null; coin: Coin; /** What the verifier asks for, in its order. */ remaining: Address[]; witness?: Uint8Array }
export async function judge(a: JudgeArgs) {
  const c = a.coin
  return ix(CORE, 'judge', vec(a.witness ?? none), [
    sw(a.caller), w(a.job), w(a.submission), w(a.worker), r(a.verifier), r(await pda.config()), w(a.serviceDest), w(a.payee ?? a.worker), r(SYSTEM),
    ...(c ? [r(c.mint), w(await pda.tokens(a.job, c.mint, c.program)), w(await pda.tokens(a.worker, c.mint, c.program)), w(await pda.tokens(a.serviceDest, c.mint, c.program)), w(a.poster), r(c.program), r(ATA_PROGRAM)] : gone(CORE, 7)),
    ...a.remaining.map(r),
  ])
}
export const skip = (a: { caller: Address; job: Address; submission: Address }) => ix(CORE, 'skip', none, [s(a.caller), w(a.job), w(a.submission)])
export const forceExpire = (a: { caller: Address; job: Address; submission: Address }) => ix(CORE, 'force_expire', none, [s(a.caller), w(a.job), w(a.submission)])
export async function refund(a: { caller: Address; job: Address; poster: Address; coin: Coin }) {
  const c = a.coin
  return ix(CORE, 'refund', none, [sw(a.caller), w(a.job), w(a.poster), r(SYSTEM), ...(c ? [r(c.mint), w(await pda.tokens(a.job, c.mint, c.program)), w(await pda.tokens(a.poster, c.mint, c.program)), r(c.program), r(ATA_PROGRAM)] : gone(CORE, 5))])
}
export const closeJob = async (a: { caller: Address; poster: Address; job: Address }) => ix(CORE, 'close_job', none, [s(a.caller), w(a.poster), w(a.job), r(await pda.config())])
export const closeSubmission = (a: { caller: Address; submission: Address; worker: Address; job: Address }) => ix(CORE, 'close_submission', none, [s(a.caller), w(a.submission), w(a.worker), r(a.job)])

/* ---- replay verifier ---- */

export interface CreatePoolArgs { creator: Address; nonce: bigint; coin: Coin; lockAmount: bigint; challengeSecs: number; voteSecs: number; unbondDelaySecs: number; quorumWeight: bigint; maxFuel: bigint; engineId: Hex32; slashToPartyBps: number }
export const createPool = async (a: CreatePoolArgs) => ix(REPLAY_VERIFIER, 'create_pool', concat(u64(a.nonce), u16(a.slashToPartyBps), u64(a.lockAmount), u32(a.challengeSecs), u32(a.voteSecs), u32(a.unbondDelaySecs), u64(a.quorumWeight), u64(a.maxFuel), unhex(a.engineId)),
  [sw(a.creator), w(await pda.pool(a.creator, a.nonce)), r(SYSTEM), r(a.coin?.mint ?? REPLAY_VERIFIER)])

export interface RunnerArgs { authority: Address; pool: Address; coin: Coin }
/** The accounts of `bond`, `withdraw` and `close_runner` after the ones that sign. */
async function own(a: RunnerArgs, more: Meta[] = []): Promise<Meta[]> {
  const runner = await pda.runner(a.pool, a.authority), c = a.coin
  return [r(a.pool), w(runner), ...more, r(SYSTEM), ...(c ? [r(c.mint), w(await pda.tokens(a.authority, c.mint, c.program)), w(await pda.tokens(runner, c.mint, c.program)), r(c.program), r(ATA_PROGRAM)] : gone(REPLAY_VERIFIER, 5))]
}
export const bond = async (a: RunnerArgs & { amount: bigint }) => ix(REPLAY_VERIFIER, 'bond', u64(a.amount), [sw(a.authority), ...(await own(a, [r(await pda.config())]))])
export const requestUnbond = async (a: { authority: Address; pool: Address; amount: bigint }) => ix(REPLAY_VERIFIER, 'request_unbond', u64(a.amount), [s(a.authority), r(a.pool), w(await pda.runner(a.pool, a.authority))])
/** After the end of the service: starts the return of a bond nobody came for. Anyone can send it, and also the two after it. */
export const retire = async (a: { caller: Address; authority: Address; pool: Address }) => ix(REPLAY_VERIFIER, 'retire', none, [s(a.caller), r(a.pool), w(await pda.runner(a.pool, a.authority)), r(await pda.config())])
/** `caller` pays the network cost. Left out: the authority itself. */
export const withdraw = async (a: RunnerArgs & { caller?: Address }) => ix(REPLAY_VERIFIER, 'withdraw', none, [sw(a.caller ?? a.authority), w(a.authority), ...(await own(a))])
export const closeRunner = async (a: RunnerArgs & { caller?: Address }) => ix(REPLAY_VERIFIER, 'close_runner', none, [sw(a.caller ?? a.authority), w(a.authority), ...(await own(a))])

export interface ClaimArgs { authority: Address; job: Address; submission: Address; pool: Address; claim: Claimed; digest: Hex32 }
const claims = (name: string) => async (a: ClaimArgs) => ix(REPLAY_VERIFIER, name, concat(u8(a.claim.status), u16(a.claim.reason), u64(a.claim.score), u64(a.claim.units), unhex(a.claim.outputHash), unhex(a.digest)),
  [sw(a.authority), r(a.job), r(a.submission), r(a.pool), w(await pda.runner(a.pool, a.authority)), w(await pda.attestation(a.submission)), r(SYSTEM)])
export const propose = claims('propose')
export const challenge = claims('challenge')
/** side: 1 the proposal, 2 the challenge, 3 neither. */
export async function vote(a: { authority: Address; pool: Address; submission: Address; round: number; side: number }) {
  const att = await pda.attestation(a.submission), runner = await pda.runner(a.pool, a.authority)
  return ix(REPLAY_VERIFIER, 'vote', u8(a.side), [sw(a.authority), r(a.pool), w(runner), w(att), w(await pda.vote(att, a.round, runner)), r(a.submission), r(SYSTEM)])
}
/** `proposer` and `challenger` are runner accounts. */
export async function resolve(a: { caller: Address; pool: Address; submission: Address; proposer: Address; challenger: Address; coin: Coin }) {
  const att = await pda.attestation(a.submission), c = a.coin
  return ix(REPLAY_VERIFIER, 'resolve', none, [sw(a.caller), r(a.pool), w(att), w(a.proposer), w(a.challenger), r(SYSTEM),
    ...(c ? [r(c.mint), w(await pda.tokens(a.proposer, c.mint, c.program)), w(await pda.tokens(a.challenger, c.mint, c.program)), w(await pda.tokens(att, c.mint, c.program)), r(c.program), r(ATA_PROGRAM)] : gone(REPLAY_VERIFIER, 6))])
}
/** `voter` and `winner` are authorities. `winner` is the party that won, or the voter when none did. */
export async function settleVote(a: { caller: Address; pool: Address; submission: Address; round: number; voter: Address; winner: Address; coin: Coin }) {
  const att = await pda.attestation(a.submission), runner = await pda.runner(a.pool, a.voter), won = await pda.runner(a.pool, a.winner), c = a.coin
  return ix(REPLAY_VERIFIER, 'settle_vote', none, [sw(a.caller), r(a.pool), w(att), w(await pda.vote(att, a.round, runner)), w(runner), w(a.voter), w(won), w(a.winner), r(SYSTEM),
    ...(c ? [r(c.mint), w(await pda.tokens(runner, c.mint, c.program)), w(await pda.tokens(won, c.mint, c.program)), w(await pda.tokens(a.winner, c.mint, c.program)), w(await pda.tokens(att, c.mint, c.program)), r(c.program), r(ATA_PROGRAM)] : gone(REPLAY_VERIFIER, 7))])
}
/** `proposer` is the runner account. */
export const release = async (a: { caller: Address; submission: Address; proposer: Address; pool: Address }) => ix(REPLAY_VERIFIER, 'release', none, [s(a.caller), w(await pda.attestation(a.submission)), w(a.proposer), r(a.pool)])
export async function closeAttestation(a: { caller: Address; submission: Address; pool: Address; rentPayer: Address; coin: Coin }) {
  const att = await pda.attestation(a.submission), c = a.coin
  return ix(REPLAY_VERIFIER, 'close_attestation', none, [sw(a.caller), w(att), w(a.rentPayer), r(a.submission), r(a.pool), r(SYSTEM),
    ...(c ? [r(c.mint), w(await pda.tokens(att, c.mint, c.program)), w(await pda.tokens(a.rentPayer, c.mint, c.program)), r(c.program), r(ATA_PROGRAM)] : gone(REPLAY_VERIFIER, 5))])
}
/** What `judge` hands to the replay verifier: the record, and the authority of the runner whose claim stands (left out while there is none). */
export const replayAccounts = async (submission: Address, authority: Address | null) => [await pda.attestation(submission), ...(authority ? [authority] : [])]

export const computeLimit = (units: number): Instruction => ({ programId: COMPUTE_BUDGET, accounts: [], data: concat(u8(2), u32(units)) })
export const computePrice = (microLamports: bigint): Instruction => ({ programId: COMPUTE_BUDGET, accounts: [], data: concat(u8(3), u64(microLamports)) })
