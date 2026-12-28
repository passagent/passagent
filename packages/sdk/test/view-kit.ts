/**
 * A chain in memory: the rules of DESIGN.md sections 4.4 and 6.2 written down a second time, and a Solana node that answers about it.
 * It writes accounts and logs byte for byte as the programs do, so what reads them here reads the real ones. Used by the tests of view.ts and of the server.
 */
import { address, base58, base64, concat, hashOf, hex, i64, key, le, sha256, u16, u32, u64, u8, unhex, utf8, vec } from '../src/bytes.ts'
import { EVENTS, OUTCOMES, SIDES } from '../src/events.ts'
import { commitment, digestOf, inputHash, seedOf } from '../src/hash.ts'
import { ATT, SIDE, TAG, type AttestationAccount, type Claim, type JobAccount, type PoolAccount, type RunnerAccount, type SubmissionAccount, type VoteAccount, packReplayCheck, packStateCheck, readReplayCheck, readStateCheck, type StateCondition } from '../src/layout.ts'
import { type Seen, countVotes, isLeftover, observe } from '../src/due.ts'
import { CORE, LOADER, NATIVE_MINT, REPLAY_VERIFIER, SIZE, STATE_VERIFIER, SYSTEM, TOKEN, TOKEN_2022, pda } from '../src/programs.ts'
import { type Rpc, RpcError } from '../src/rpc.ts'
import type { Address, Hex32 } from '../src/types.ts'

const ZERO = '0'.repeat(64), RENT = 1_000_000n
export const who = (name: string): Address => address(sha256(utf8(`who:${name}`)))
const pad = (n: number, ...parts: Uint8Array[]) => { const b = concat(...parts); if (b.length > n) throw new Error(`${b.length} bytes do not fit ${n}`); const o = new Uint8Array(n); o.set(b); return o }
const orZero = (a: Address | null) => key(a ?? NATIVE_MINT)
export const write = {
  config: (serviceBps: number, closedAt = 0) => pad(SIZE.config, TAG.config, u8(1), u8(255), orZero(null), u16(serviceBps), key(who('service')), i64(closedAt)),
  job: (j: JobAccount) => pad(SIZE.job, TAG.job, u8(j.version), u8(j.bump), u8(j.state), u8(j.verifierAbi), key(j.poster), u64(j.nonce), key(j.verifier), key(j.rewardMint), u64(j.reward), u64(j.serviceAmount), u64(j.verifyPay), u64(j.commitDeposit), u64(j.bonus), i64(j.createdAt), u64(j.createdSlot), i64(j.deadline), u32(j.verdictTimeoutSecs), u32(j.maxArtifactLen), u32(j.commitCount), u32(j.headSeq),
    unhex(j.checkHash), unhex(j.paramsHash), unhex(j.metaHash), orZero(j.parent), u8(j.checkData.length), pad(128, j.checkData), orZero(j.winner), unhex(j.winnerDigest), i64(j.paidAt), orZero(j.onlyWorker), i64(j.headSince)),
  submission: (s: SubmissionAccount) => pad(SIZE.submission, TAG.submission, u8(s.version), u8(s.bump), u8(s.state), u8(s.verdictStatus), key(s.job), u64(s.jobCreatedSlot), u32(s.seq), key(s.worker), unhex(s.commitment), u64(s.commitSlot), i64(s.committedAt), u64(s.deposit), unhex(s.artifactHash), u32(s.artifactLen), unhex(s.seed), i64(s.revealedAt), u16(s.reason), u64(s.score), u64(s.units), unhex(s.outputHash), unhex(s.digest), i64(s.settledAt), orZero(s.payee)),
  pool: (p: PoolAccount) => pad(SIZE.pool, TAG.pool, u8(p.version), u8(p.bump), u16(p.slashToPartyBps), key(p.creator), u64(p.nonce), key(p.bondMint), u64(p.lockAmount), u32(p.challengeSecs), u32(p.voteSecs), u32(p.unbondDelaySecs), u64(p.quorumWeight), u64(p.maxFuel), unhex(p.engineId), i64(p.createdAt)),
  runner: (r: RunnerAccount) => pad(SIZE.runner, TAG.runner, u8(r.version), u8(r.bump), u16(0), key(r.pool), key(r.authority), u64(r.bonded), u64(r.locked), u64(r.unbonding), i64(r.unbondAt), u64(r.verdicts), u32(r.challenges), u32(r.votes), u32(r.disputesWon), u32(r.disputesLost), u64(r.slashed), i64(r.lastActive)),
  attestation: (a: AttestationAccount) => pad(SIZE.attestation, TAG.attestation, u8(a.version), u8(a.bump), u8(a.state), u8(a.outcome), key(a.submission), key(a.job), key(a.pool), key(a.rentPayer), u32(a.round), claim(a.proposed), claim(a.challenge), i64(a.challengeEndsAt), i64(a.voteEndsAt), u64(a.votesProposed), u64(a.votesChallenge), u64(a.votesNeither), u32(a.voters), u32(a.votesSettled), u8(a.finalSide), u8(a.locksReleased), u64(a.slashPot), u64(a.winningWeight), u64(a.submissionCommitSlot)),
  vote: (v: VoteAccount) => pad(SIZE.vote, TAG.vote, u8(v.version), u8(v.bump), u8(v.side), u8(0), key(v.attestation), key(v.runner), u32(v.round), u64(v.weight)),
  mint: (decimals: number, freeze: boolean) => concat(u32(0), new Uint8Array(32), u64(10n ** 15n), u8(decimals), u8(1), u32(freeze ? 1 : 0), new Uint8Array(32)),
  tokens: (mint: Address, owner: Address, amount: bigint) => pad(165, key(mint), key(owner), u64(amount), new Uint8Array(36), u8(1)),
}
const claim = (c: Claim) => concat(key(c.runner), u8(c.status), u16(c.reason), u64(c.score), u64(c.units), unhex(c.outputHash), unhex(c.digest), i64(c.at))
const NO_CLAIM: Claim = { runner: NATIVE_MINT, status: 0, reason: 0, score: 0n, units: 0n, outputHash: ZERO, digest: ZERO, at: 0 }
/** The log line of an event, written from the same list that reads it. */
export function eventLine(type: string, data: Record<string, any>): { program: Address; line: string } {
  const [struct, , program, fields] = EVENTS.find((e) => e[1] === type)!
  const one = (name: string, kind: string) => { const v = data[name]; if (v === undefined) throw new Error(`${type} has no ${name}`); return kind === 'key' ? key(v) : kind === 'opt' ? orZero(v) : kind === 'h32' ? unhex(v) : kind === 'h32?' ? unhex(v ?? ZERO) : kind === 'vec' ? vec(v) : kind === 'bool' ? u8(v ? 1 : 0) : le(BigInt(v), ({ u8: 1, u16: 2, u32: 4, u64: 8, i64: 8 } as Record<string, number>)[kind]!) }
  return { program, line: `Program data: ${base64(concat(sha256(utf8(`event:${struct}`)).slice(0, 8), ...fields.map(([n, k]) => one(n, k))))}` }
}

export interface Tx { signature: string; slot: number; index: number; at: number; signer: Address; writable: Address[]; logs: string[]; failed: boolean }
type Kinds = { job: JobAccount; submission: SubmissionAccount; pool: PoolAccount; runner: RunnerAccount; attestation: AttestationAccount; vote: VoteAccount }
type Held = { [K in keyof Kinds]: { kind: K; owner: Address; lamports: bigint; is: Kinds[K] } }[keyof Kinds]
export interface Verdict0 { status: 1 | 2; reason?: number; score?: bigint; units?: bigint; output?: string }
const no = (name: string): never => { throw new Error(name) }

export class Chain {
  now: number; slot: number; deployed = true; serviceBps = 0; immutable = true; closedAt = 0; /** The programs were closed: their code is gone, their accounts are not. */ gone = false; index = 0; count = 0
  txs: Tx[] = []; held = new Map<Address, Held>(); others = new Map<Address, Seen>(); salts = new Map<Address, { salt: Uint8Array; hash: Hex32; len: number }>(); outputs = new Map<Hex32, string>()
  constructor(now = 1_798_200_000, slot = 485_000_000) { this.now = now; this.slot = slot }
  /** Time goes on, five slots a second. */
  pass(secs: number) { this.now += secs; this.slot += secs * 5; this.index = 0; return this }

  get<K extends keyof Kinds>(kind: K, id: Address): Kinds[K] { const h = this.held.get(id); if (h?.kind !== kind) throw new Error(`no ${kind} at ${id}`); return h.is as Kinds[K] }
  has(kind: keyof Kinds, id: Address) { return this.held.get(id)?.kind === kind }
  put<K extends keyof Kinds>(kind: K, id: Address, is: Kinds[K]) { const old = this.held.get(id); this.held.set(id, { kind, is, owner: kind === 'job' || kind === 'submission' ? CORE : REPLAY_VERIFIER, lamports: old?.lamports ?? RENT } as Held) }
  tx(signer: Address, writable: Address[], events: [string, Record<string, any>][], failed = false): Tx {
    const logs: string[] = [`Program ${SYSTEM} invoke [1]`, `Program ${SYSTEM} success`]
    for (const [type, data] of events) { const { program, line } = eventLine(type, data); logs.push(`Program ${program} invoke [1]`, line, `Program ${program} success`) }
    if (!events.length) logs.push(`Program ${REPLAY_VERIFIER} invoke [1]`, `Program ${REPLAY_VERIFIER} success`)
    const t: Tx = { signature: base58(concat(sha256(utf8(`tx ${this.count++}`)), sha256(utf8('second half')))), slot: this.slot, index: this.index++, at: this.now, signer, writable: [...new Set(writable)], logs, failed }
    this.txs.push(t); return t
  }

  /* ---- the replay verifier ---- */
  async createPool(o: Partial<PoolAccount> = {}): Promise<Address> {
    const p: PoolAccount = { version: 1, bump: 1, slashToPartyBps: 5000, creator: who('creator'), nonce: BigInt(this.count), bondMint: NATIVE_MINT, lockAmount: 250_000_000n, challengeSecs: 600, voteSecs: 3600, unbondDelaySecs: 86_400, quorumWeight: 750_000_000n, maxFuel: 20_000_000_000n, engineId: hashOf('engine'), createdAt: this.now, ...o }, id = await pda.pool(p.creator, p.nonce)
    this.put('pool', id, p); this.tx(p.creator, [id], [['pool.created', { pool: id, ...p }]]); return id
  }
  async bond(pool: Address, authority: Address, amount: bigint): Promise<Address> {
    const id = await pda.runner(pool, authority), r: RunnerAccount = this.has('runner', id) ? { ...this.get('runner', id) } : { version: 1, bump: 1, pool, authority, bonded: 0n, locked: 0n, unbonding: 0n, unbondAt: 0, verdicts: 0n, challenges: 0, votes: 0, disputesWon: 0, disputesLost: 0, slashed: 0n, lastActive: 0 }
    r.bonded += amount; this.put('runner', id, r); this.tx(authority, [id], [['runner.bonded', { pool, runner: id, authority, amount }]]); return id
  }
  unbond(id: Address, amount: bigint) { const r = { ...this.get('runner', id) }; if (amount > r.bonded - r.locked) no('BondLocked'); r.bonded -= amount; r.unbonding += amount; r.unbondAt = this.now + this.get('pool', r.pool).unbondDelaySecs; this.put('runner', id, r); this.tx(r.authority, [id], [['runner.unbonding', { pool: r.pool, runner: id, authority: r.authority, amount, availableAt: r.unbondAt }]]) }
  withdraw(id: Address) { const r = { ...this.get('runner', id) }; if (this.now < r.unbondAt || !r.unbonding) no('UnbondNotReady'); const amount = r.unbonding; r.unbonding = 0n; this.put('runner', id, r); this.tx(r.authority, [id], [['runner.withdrawn', { pool: r.pool, runner: id, authority: r.authority, amount }]]) }
  #lock(id: Address, count: 'verdicts' | 'challenges' | 'votes') { const r = { ...this.get('runner', id) }, p = this.get('pool', r.pool); if (r.bonded - r.locked < p.lockAmount) no('BondTooLow'); r.locked += p.lockAmount; if (count === 'verdicts') r.verdicts++; else r[count]++; r.lastActive = this.now; this.put('runner', id, r) }
  #free(id: Address, lose = 0n, win = 0n) { if (!this.has('runner', id)) return; const r = { ...this.get('runner', id) }, lock = this.get('pool', r.pool).lockAmount; r.locked -= lock; r.bonded += win - lose; r.slashed += lose; this.put('runner', id, r) }
  #claim(sub: Address, runner: Address, v: Verdict0): Claim {
    const s = this.get('submission', sub), j = this.get('job', s.job), output = v.output ?? '', c = { status: v.status, reason: v.reason ?? (v.status === 1 ? 0 : 1), score: v.score ?? 0n, units: v.units ?? 1000n, outputHash: hashOf(output) }; this.outputs.set(c.outputHash, output)
    return { runner, ...c, digest: digestOf(j.checkHash, inputHash(j.paramsHash, s.artifactHash, s.seed), c), at: this.now }
  }
  #said(sub: Address, c: Claim, round: number, pool: Address) { const { runner, status, reason, score, units, outputHash, digest } = c; return { submission: sub, job: this.get('submission', sub).job, pool, runner: this.get('runner', runner).authority, round, status, reason, score, units, outputHash, digest } }
  async propose(sub: Address, runner: Address, v: Verdict0): Promise<Address> {
    const s = this.get('submission', sub), j = this.get('job', s.job), id = await pda.attestation(sub), pool = this.get('runner', runner).pool, p = this.get('pool', pool), check = readReplayCheck(j.checkData)
    if (j.verifier !== REPLAY_VERIFIER || j.state !== 0 || j.createdSlot !== s.jobCreatedSlot) no('JobNotOpen'); if (check?.pool !== pool) no('PoolMismatch'); if (s.state !== 1) no('NotRevealed')
    const old = this.has('attestation', id) ? this.get('attestation', id) : null
    if (old) { const left = isLeftover(old, s); if (!left && old.state !== ATT.none) no('AlreadyProposed'); if (old.votesSettled !== old.voters) no('VotesUnsettled'); if (left && old.state !== ATT.none && (old.state !== ATT.final || !(old.locksReleased & 1) || (old.challenge.status !== 0 && !(old.locksReleased & 2)))) no('VotesUnsettled') }
    if (j.verdictTimeoutSecs < p.challengeSecs + p.voteSecs + 600) no('TimeoutTooShort'); if (v.reason === 20 && this.now < s.revealedAt + 300) no('GraceNotOver')
    this.#lock(runner, 'verdicts')
    const a: AttestationAccount = { version: 1, bump: 1, state: ATT.proposed, outcome: 0, submission: sub, job: s.job, pool, rentPayer: old?.rentPayer ?? this.get('runner', runner).authority, round: old ? old.round + (old.state === ATT.none ? 0 : 1) : 0, proposed: this.#claim(sub, runner, v), challenge: NO_CLAIM, challengeEndsAt: this.now + p.challengeSecs, voteEndsAt: 0, votesProposed: 0n, votesChallenge: 0n, votesNeither: 0n, voters: 0, votesSettled: 0, finalSide: 0, locksReleased: 0, slashPot: 0n, winningWeight: 0n, submissionCommitSlot: s.commitSlot }
    this.put('attestation', id, a); this.tx(this.get('runner', runner).authority, [runner, id], [['verdict.proposed', { ...this.#said(sub, a.proposed, a.round, pool), challengeEndsAt: a.challengeEndsAt }]]); return id
  }
  challenge(att: Address, runner: Address, v: Verdict0) {
    const a = { ...this.get('attestation', att) }, s = this.get('submission', a.submission); if (isLeftover(a, s)) no('AttestationMismatch'); if (a.state !== ATT.proposed) no('WrongState'); if (this.now >= a.challengeEndsAt) no('ChallengeWindowClosed'); if (runner === a.proposed.runner) no('SelfChallenge')
    const c = this.#claim(a.submission, runner, v); if (c.digest === a.proposed.digest) no('SameVerdict'); this.#lock(runner, 'challenges')
    a.challenge = c; a.state = ATT.challenged; a.voteEndsAt = this.now + this.get('pool', a.pool).voteSecs; this.put('attestation', att, a); this.tx(this.get('runner', runner).authority, [runner, att], [['verdict.challenged', { ...this.#said(a.submission, c, a.round, a.pool), voteEndsAt: a.voteEndsAt }]])
  }
  async vote(att: Address, runner: Address, side: 1 | 2 | 3): Promise<Address> {
    const a = { ...this.get('attestation', att) }, id = await pda.vote(att, a.round, runner); if (a.state !== ATT.challenged) no('WrongState'); if ([a.proposed.runner, a.challenge.runner].includes(runner)) no('PartyCannotVote'); if (this.held.has(id)) no('AlreadyVoted'); if (this.now >= a.voteEndsAt) no('VoteWindowClosed')
    this.#lock(runner, 'votes'); const weight = this.get('runner', runner).bonded
    if (side === 1) a.votesProposed += weight; else if (side === 2) a.votesChallenge += weight; else a.votesNeither += weight
    a.voters++; this.put('attestation', att, a); this.put('vote', id, { version: 1, bump: 1, side, attestation: att, runner, round: a.round, weight })
    this.tx(this.get('runner', runner).authority, [runner, att, id], [['verdict.voted', { submission: a.submission, job: a.job, pool: a.pool, runner: this.get('runner', runner).authority, round: a.round, side, weight }]]); return id
  }
  resolve(att: Address) {
    const a = { ...this.get('attestation', att) }, p = this.get('pool', a.pool); if (a.state !== ATT.challenged) no('WrongState'); if (this.now < a.voteEndsAt) no('VoteWindowOpen')
    const { side, outcome } = countVotes(a, p.quorumWeight), round = a.round, [one, two] = [a.proposed.runner, a.challenge.runner], party = (p.lockAmount * BigInt(p.slashToPartyBps)) / 10_000n, final = side === 1 ? a.proposed.digest : side === 2 ? a.challenge.digest : null
    a.finalSide = side; a.locksReleased = 3; a.slashPot = 0n; a.winningWeight = 0n
    if (side === 1 || side === 2) { const [win, lose] = side === 1 ? [one, two] : [two, one]; this.#free(win, 0n, party); this.#free(lose, p.lockAmount); a.slashPot = p.lockAmount - party; a.winningWeight = side === 1 ? a.votesProposed : a.votesChallenge; a.state = ATT.final; a.outcome = side === 1 ? 2 : 3 }
    else { const lose = side === 3 ? p.lockAmount : 0n; this.#free(one, lose); this.#free(two, lose); a.slashPot = 2n * lose; a.winningWeight = side === 3 ? a.votesNeither : 0n; Object.assign(a, { proposed: NO_CLAIM, challenge: NO_CLAIM, challengeEndsAt: 0, voteEndsAt: 0, round: a.round + 1, state: ATT.none, outcome: 0 }) }
    for (const [r, k] of [[one, 1], [two, 2]] as const) if (side === 1 || side === 2) { const x = { ...this.get('runner', r) }; if (k === side) x.disputesWon++; else x.disputesLost++; this.put('runner', r, x) }
    this.put('attestation', att, a); this.tx(who('janitor'), [att, one, two], [['verdict.resolved', { submission: a.submission, job: a.job, pool: a.pool, round, outcome: OUTCOMES.indexOf(outcome), finalDigest: final }]])
  }
  settleVote(id: Address) {
    const v = this.get('vote', id), a = { ...this.get('attestation', v.attestation) }, lock = this.get('pool', a.pool).lockAmount; if (!((a.state === ATT.final && a.round === v.round) || (a.state === ATT.none && a.round === v.round + 1))) no('NotResolved')
    if (v.side === a.finalSide && a.finalSide) this.#free(v.runner, 0n, (a.slashPot * v.weight) / a.winningWeight); else if (a.finalSide && a.finalSide !== SIDE.neither && v.side !== SIDE.neither) this.#free(v.runner, lock); else this.#free(v.runner)
    a.votesSettled++; this.held.delete(id); this.put('attestation', v.attestation, a); this.tx(who('janitor'), [id, v.runner, v.attestation], [])
  }
  release(att: Address) {
    const a = { ...this.get('attestation', att) }; if (a.state !== ATT.proposed) no('WrongState'); if (this.now < a.challengeEndsAt) no('ChallengeWindowOpen')
    a.state = ATT.final; a.outcome = 1; a.finalSide = 1; a.locksReleased = 1; this.#free(a.proposed.runner); this.put('attestation', att, a)
    this.tx(who('janitor'), [att, a.proposed.runner], [['verdict.resolved', { submission: a.submission, job: a.job, pool: a.pool, round: a.round, outcome: 1, finalDigest: a.proposed.digest }]])
  }
  closeAttestation(att: Address) {
    const a = this.get('attestation', att), s = this.has('submission', a.submission) ? this.get('submission', a.submission) : null; if (s && s.state === 1 && !isLeftover(a, s)) no('WrongState'); if (a.state === ATT.proposed || a.state === ATT.challenged) no('WrongState'); if (a.votesSettled !== a.voters) no('VotesUnsettled')
    this.held.delete(att); this.tx(a.rentPayer, [att], [])
  }

  /* ---- the core ---- */
  async createJob(o: { poster?: Address; nonce?: bigint; reward?: bigint; pool?: Address; state?: StateCondition; checkHash?: Hex32; paramsHash?: Hex32; metaHash?: Hex32; deadline?: number; timeout?: number; onlyWorker?: Address | null; mint?: Address; verifyPay?: bigint; deposit?: bigint; parent?: Address | null; verifier?: Address }): Promise<Address> {
    const poster = o.poster ?? who('poster'), nonce = o.nonce ?? BigInt(this.count + 1), id = await pda.job(poster, nonce), reward = o.reward ?? 100_000_000n; if (this.held.has(id)) no('exists')
    const j: JobAccount = { version: 1, bump: 1, state: 0, verifierAbi: 1, poster, nonce, verifier: o.verifier ?? (o.state ? STATE_VERIFIER : REPLAY_VERIFIER), rewardMint: o.mint ?? NATIVE_MINT, reward, serviceAmount: (reward * BigInt(this.serviceBps)) / 10_000n, verifyPay: o.verifyPay ?? (o.state ? 0n : 2_000_000n), commitDeposit: o.deposit ?? 2_000_000n, bonus: 0n, createdAt: this.now, createdSlot: BigInt(this.slot), deadline: this.now + (o.deadline ?? 86_400), verdictTimeoutSecs: o.timeout ?? (o.state ? 600 : 6000), maxArtifactLen: o.state ? 0 : 262_144, commitCount: 0, headSeq: 0,
      checkHash: o.checkHash ?? ZERO, paramsHash: o.paramsHash ?? hashOf(''), metaHash: o.metaHash ?? ZERO, parent: o.parent ?? null, checkData: o.state ? packStateCheck(o.state) : o.pool ? packReplayCheck({ pool: o.pool, fuelLimit: 200_000_000n }) : new Uint8Array(0), winner: null, winnerDigest: ZERO, paidAt: 0, onlyWorker: o.onlyWorker ?? null, headSince: this.now }
    this.put('job', id, j); this.tx(poster, [poster, id], [['job.created', { job: id, ...j }]]); return id
  }
  async commit(job: Address, worker: Address, artifact = 'work'): Promise<Address> {
    const j = { ...this.get('job', job) }, id = await pda.submission(job, j.commitCount); if (j.state !== 0) no('JobNotOpen'); if (this.now > j.deadline) no('DeadlinePassed'); if (j.onlyWorker && j.onlyWorker !== worker) no('WorkerNotAllowed'); if (this.held.has(id)) no('exists')
    const salt = sha256(utf8(`salt ${this.count}`)), bytes = j.verifier === STATE_VERIFIER ? new Uint8Array(0) : utf8(artifact), hash = hashOf(bytes), c = commitment({ job, worker, artifactHash: hash, artifactLen: bytes.length, salt }); this.salts.set(id, { salt, hash, len: bytes.length })
    const s: SubmissionAccount = { version: 1, bump: 1, state: 0, verdictStatus: 0, job, jobCreatedSlot: j.createdSlot, seq: j.commitCount, worker, commitment: c, commitSlot: BigInt(this.slot), committedAt: this.now, deposit: j.commitDeposit, artifactHash: ZERO, artifactLen: 0, seed: ZERO, revealedAt: 0, reason: 0, score: 0n, units: 0n, outputHash: ZERO, digest: ZERO, settledAt: 0, payee: null }
    j.commitCount++; this.put('job', job, j); this.put('submission', id, s); this.tx(worker, [worker, job, id], [['submission.committed', { job, submission: id, worker, seq: s.seq, commitSlot: s.commitSlot, commitment: c, deposit: s.deposit }]]); return id
  }
  reveal(id: Address) {
    const s = { ...this.get('submission', id) }, x = this.salts.get(id)!; if (s.state !== 0) no('NotCommitted'); if (BigInt(this.slot) <= s.commitSlot) no('RevealTooEarly'); if (BigInt(this.slot) > s.commitSlot + 400n) no('RevealWindowClosed')
    Object.assign(s, { state: 1, artifactHash: x.hash, artifactLen: x.len, seed: seedOf(sha256(utf8(`slot ${s.commitSlot}`)), id), revealedAt: this.now }); this.put('submission', id, s)
    this.tx(s.worker, [s.worker, id], [['submission.revealed', { job: s.job, submission: id, worker: s.worker, seq: s.seq, artifactHash: s.artifactHash, artifactLen: s.artifactLen, seed: s.seed }]])
  }
  #head(id: Address, state: number) { const s = { ...this.get('submission', id) }, j = this.has('job', s.job) ? { ...this.get('job', s.job) } : no('JobNotOpen'); if (j.state !== 0 || j.createdSlot !== s.jobCreatedSlot) no('JobNotOpen'); if (s.state !== state) no(state ? 'NotRevealed' : 'NotCommitted'); if (s.seq !== j.headSeq) no('NotHead'); return { s, j } }
  /** What the verifier answers, or null while it says pending. */
  async verdictOf(id: Address): Promise<{ c: Omit<Claim, 'digest' | 'runner'>; payee: Address | null } | null> {
    const s = this.get('submission', id), j = this.get('job', s.job)
    if (j.verifier === STATE_VERIFIER) { const o = observe(readStateCheck(j.checkData)!, this.seen(readStateCheck(j.checkData)!.target)); return { c: { status: o.pass ? 1 : 2, reason: o.pass ? 0 : 30, score: o.score, units: 0n, outputHash: hashOf(o.bytes), at: this.now }, payee: null } }
    const at = await pda.attestation(id), a = this.has('attestation', at) ? this.get('attestation', at) : null; if (j.verifier !== REPLAY_VERIFIER) no('VerifierFailed'); if (!a || isLeftover(a, s)) return null
    const c = a.state === ATT.proposed && this.now >= a.challengeEndsAt ? a.proposed : a.state === ATT.final ? (a.finalSide === 2 ? a.challenge : a.proposed) : null
    return c && { c, payee: this.get('runner', c.runner).authority }
  }
  async judge(id: Address): Promise<'passed' | 'failed' | 'unjudged'> {
    const { s, j } = this.#head(id, 1), v = await this.verdictOf(id), ends = (state: number) => { s.state = state; s.settledAt = this.now; this.put('submission', id, s); this.put('job', s.job, j) }, next = () => { j.headSeq++; j.headSince = this.now }
    if (!v) { if (this.now <= s.revealedAt + j.verdictTimeoutSecs) no('VerdictPending'); next(); ends(5); this.tx(who('janitor'), [s.job, id], [['submission.unjudged', { job: s.job, submission: id, seq: s.seq, forced: false }]]); return 'unjudged' }
    const digest = digestOf(j.checkHash, inputHash(j.paramsHash, s.artifactHash, s.seed), v.c); Object.assign(s, { verdictStatus: v.c.status, reason: v.c.reason, score: v.c.score, units: v.c.units, outputHash: v.c.outputHash, digest, payee: v.payee })
    const said = { job: s.job, submission: id, worker: s.worker, seq: s.seq, digest, reason: s.reason, score: s.score, units: s.units, outputHash: s.outputHash, payee: s.payee }, touched = [s.job, id, s.worker]
    if (v.c.status === 1) { const bonus = j.bonus; j.bonus = 0n; j.state = 1; j.winner = id; j.winnerDigest = digest; j.paidAt = this.now; s.deposit = 0n; ends(2); this.tx(who('janitor'), touched, [['submission.passed', said], ['job.paid', { job: s.job, submission: id, worker: s.worker, reward: j.reward, mint: j.rewardMint, bonus, digest }]]); return 'passed' }
    j.bonus += s.deposit - (v.payee ? j.verifyPay : 0n); s.deposit = 0n; next(); ends(3); this.tx(who('janitor'), touched, [['submission.failed', said]]); return 'failed'
  }
  skip(id: Address) { const { s, j } = this.#head(id, 0); if (BigInt(this.slot) <= s.commitSlot + 400n) no('NotAbandoned'); const deposit = s.deposit; j.bonus += deposit; Object.assign(s, { state: 4, deposit: 0n, settledAt: this.now }); j.headSeq++; j.headSince = this.now; this.put('submission', id, s); this.put('job', s.job, j); this.tx(who('janitor'), [s.job, id], [['submission.abandoned', { job: s.job, submission: id, seq: s.seq, deposit }]]) }
  forceExpire(id: Address) { const { s, j } = this.#head(id, 1); if (!(this.now > s.revealedAt + 2 * j.verdictTimeoutSecs && this.now >= j.headSince + 600)) no('NotExpired'); s.state = 5; s.settledAt = this.now; j.headSeq++; j.headSince = this.now; this.put('submission', id, s); this.put('job', s.job, j); this.tx(who('janitor'), [s.job, id], [['submission.unjudged', { job: s.job, submission: id, seq: s.seq, forced: true }]]) }
  refund(job: Address) { const j = this.has('job', job) ? this.get('job', job) : no('JobNotOpen'); if (j.state !== 0) no('JobNotOpen'); if (this.now <= j.deadline) no('DeadlineNotReached'); if (j.headSeq !== j.commitCount) no('LiveSubmissions'); this.held.delete(job); this.tx(who('janitor'), [job, j.poster], [['job.returned', { job, poster: j.poster, reward: j.reward, mint: j.rewardMint, bonus: j.bonus }]]) }
  closeJob(job: Address) { const j = this.get('job', job); if (j.state !== 1) no('NotTerminal'); this.held.delete(job); this.tx(j.poster, [job, j.poster], [['job.closed', { job, returned: RENT }]]) }
  closeSubmission(id: Address) { const s = this.get('submission', id), j = this.has('job', s.job) ? this.get('job', s.job) : null; if (s.state < 2 && j && j.state === 0 && j.createdSlot === s.jobCreatedSlot) no('NotTerminal'); this.held.delete(id); this.tx(s.worker, [id, s.worker], [['submission.closed', { job: s.job, submission: id, worker: s.worker, returned: RENT + s.deposit }]]) }

  /* ---- a node ---- */
  seen(a: Address): Seen | null { const h = this.held.get(a); return h ? { owner: h.owner, lamports: h.lamports + (h.kind === 'submission' ? h.is.deposit : 0n), data: (write[h.kind] as (x: any) => Uint8Array)(h.is) } : this.others.get(a) ?? null }
  calls: string[] = []; down = false; noProgramAccounts = false; ids: Address[] = []
  async setUp() { const programs = [CORE, STATE_VERIFIER, REPLAY_VERIFIER]; this.ids = [...programs, await pda.config(), ...(await Promise.all(programs.map(pda.programData)))]; return this }
  #program(a: Address): Seen & { executable?: boolean } | null { const i = this.ids.indexOf(a); if (i < 0 || !this.deployed || (this.gone && i > 3)) return null; return i < 3 ? { owner: LOADER, lamports: 1n, data: new Uint8Array(36), executable: true } : i === 3 ? { owner: CORE, lamports: 1n, data: write.config(this.serviceBps, this.closedAt) } : { owner: LOADER, lamports: 1n, data: concat(u32(3), u64(1), u8(this.immutable ? 0 : 1), key(who('upgrader')), new Uint8Array(400)) } }
  rpc: Rpc = async (method, params = []): Promise<any> => {
    this.calls.push(method); if (this.down) throw new Error(`${method}: no connection`)
    const [a, o] = params as [any, any], context = { slot: this.slot }, cut = (d: Uint8Array) => (o?.dataSlice ? d.slice(o.dataSlice.offset, o.dataSlice.offset + o.dataSlice.length) : d)
    const show = (id: Address) => { const x = this.#program(id) ?? this.seen(id); return x && { owner: x.owner, lamports: Number(x.lamports), executable: 'executable' in x && !!x.executable, data: o?.encoding === 'jsonParsed' && (x.owner === TOKEN || x.owner === TOKEN_2022) ? { parsed: { type: x.data.length === 82 ? 'mint' : 'account' } } : [base64(cut(x.data)), 'base64'] } }
    if (method === 'getSlot') return this.slot
    if (method === 'getAccountInfo') return { context, value: show(a) }
    if (method === 'getMultipleAccounts') { if (a.length > 100) throw new RpcError(-32602, 'too many'); if ((o?.minContextSlot ?? 0) > this.slot) throw new RpcError(-32016, 'behind'); return { context, value: a.map(show) } }
    if (method === 'getProgramAccounts') { if (this.noProgramAccounts) throw new RpcError(-32010, 'excluded from account secondary indexes'); return { context, value: this.deployed ? [...this.held].filter(([, h]) => h.owner === a).map(([pubkey]) => ({ pubkey, account: show(pubkey) })).concat(a === CORE ? [{ pubkey: this.ids[3]!, account: show(this.ids[3]!) }] : []) : [] } }
    if (method === 'getSignaturesForAddress') { const all = this.txs.filter((t) => t.logs.includes(`Program ${a} invoke [1]`)).toReversed(), at = o.before ? all.findIndex((t) => t.signature === o.before) + 1 : 0; return all.slice(at, at + (o.limit ?? 1000)).map((t) => ({ signature: t.signature, slot: t.slot, transactionIndex: t.index, blockTime: t.at, err: t.failed ? { InstructionError: [0, 'x'] } : null })) }
    if (method === 'getTransaction') { const t = this.txs.find((x) => x.signature === a); return t ? { slot: t.slot, transactionIndex: t.index, blockTime: t.at, transaction: { message: { header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 }, accountKeys: [t.signer, ...t.writable.filter((x) => x !== t.signer), CORE] } }, meta: { err: t.failed ? {} : null, logMessages: t.logs, loadedAddresses: { writable: [], readonly: [] } } } : null }
    if (method === 'getRecentPerformanceSamples') return [{ numSlots: 300, samplePeriodSecs: 60 }]
    if (method === 'getBalance') return { context, value: Number(this.seen(a)?.lamports ?? 0n) }
    if (method === 'getLatestBlockhash') return { context, value: { blockhash: who('blockhash'), lastValidBlockHeight: 1 } }
    if (method === 'sendTransaction') return base58(new Uint8Array(64).fill(7))
    throw new RpcError(-32601, `no ${method}`)
  }
}
/** Numbers that look random and are the same in every run. */
export function dice(seed: number) { let x = seed >>> 0; const next = () => { x = (x + 0x6d2b79f5) >>> 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }; return { next, below: (n: number) => Math.floor(next() * n), pick: <T>(l: readonly T[]): T => l[Math.floor(next() * l.length)]! } }
export { SIDES, hex }
