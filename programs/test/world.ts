/** A chain in memory with the built programs on it, and people who use them. */
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { Clock, FailedTransactionMetadata, LiteSVM, Rent } from 'litesvm'
import { address, concat, hashOf, key, le, unbase58, u32, u64, u8 } from '../../packages/sdk/src/bytes.ts'
import { errorName } from '../../packages/sdk/src/errors.ts'
import { eventsOf, type ProgramEvent } from '../../packages/sdk/src/events.ts'
import { commitment, digestOf, inputHash, type Claimed } from '../../packages/sdk/src/hash.ts'
import * as ix from '../../packages/sdk/src/ix.ts'
import { ATT, packReplayCheck, readAttestation, readConfig, readJob, readPool, readRunner, readSubmission, readTokenAccount, readVote } from '../../packages/sdk/src/layout.ts'
import { ATA_PROGRAM, CORE, LOADER, REPLAY_VERIFIER, STATE_VERIFIER, SYSTEM, TOKEN, TOKEN_2022, pda } from '../../packages/sdk/src/programs.ts'
import { compile, encodeTx } from '../../packages/sdk/src/tx.ts'
import type { Address, Hex32, Instruction } from '../../packages/sdk/src/types.ts'

export const STUB = 'StubVerif1er1111111111111111111111111111111'
export const SOL = 1_000_000_000n, H = hashOf('')
export const someone = (): Address => address(randomBytes(32))
export const bytes = (n: number) => new Uint8Array(randomBytes(n))
const so = (name: string) => new Uint8Array(readFileSync(new URL(`../target/deploy/${name}.so`, import.meta.url)))
const FILES: [Address, Uint8Array][] = [[CORE, so('escrow_core')], [STATE_VERIFIER, so('verifier_state')], [REPLAY_VERIFIER, so('verifier_replay')], [STUB, so('stub_verifier')]]
const at = (a: Address, space: bigint, data: Uint8Array, owner: Address, lamports: bigint, executable = false) => ({ address: a, data, executable, lamports, programAddress: owner, space }) as never

export interface Done { cu: number; logs: string[]; events: ProgramEvent[] }
export interface Post { poster: Address; nonce: bigint; reward: bigint; verifyPay: bigint; commitDeposit: bigint; deadline: number; verdictTimeoutSecs: number; maxArtifactLen: number; checkHash: Hex32; paramsHash: Hex32; metaHash: Hex32; parent: Address | null; onlyWorker: Address | null; checkData: Uint8Array; verifier: Address; coin: ix.Coin }
export interface Sub { id: Address; job: Address; seq: number; worker: Address; artifactHash: Hex32; artifactLen: number; salt: Uint8Array }

export class World {
  svm = new LiteSVM().withSigverify(false).withBlockhashCheck(false)
  admin = this.rich(); service = this.rich(); nonce = 0n
  cu = new Map<string, number[]>()
  constructor() {
    this.svm.setRent(new Rent(2575n, 1, 50))
    this.time(1_800_000_000, 1000n)
    for (const [id, elf] of FILES) this.program(id, elf, id === CORE ? this.admin : null)
  }
  /** One more program, at an address of its own. */
  async another(elf: Uint8Array, authority: string | null) { const id = someone(); seen.set(id, await pda.programData(id)); this.program(id, elf, authority); return id }
  static async open(serviceBps = 100) { const w = new World(); await w.ok([await ix.initialize({ payer: w.admin, serviceDest: w.service, serviceBps, authority: w.admin })]); return w }

  /* ---- chain ---- */
  /** Puts a program there as the upgradeable loader leaves it, with or without somebody who may change it. */
  program(id: Address, elf: Uint8Array, authority: string | null) {
    const data = dataOf(id), head = concat(u32(3), u64(0), u8(authority ? 1 : 0), authority ? key(authority) : new Uint8Array(32)), body = concat(head, elf)
    this.svm.setAccount(at(data, BigInt(body.length), body, LOADER, this.rent(body.length)))
    this.svm.setAccount(at(id, 36n, concat(u32(2), key(data)), LOADER, this.rent(36), true))
  }
  rich(lamports = 100n * SOL): Address { const a = someone(); this.svm.airdrop(a as never, lamports as never); return a }
  rent(n: number) { return this.svm.minimumBalanceForRentExemption(BigInt(n)) }
  get now() { return Number(this.svm.getClock().unixTimestamp) }
  get slot() { return this.svm.getClock().slot }
  time(now: number, slot = this.slot) {
    this.svm.setClock(new Clock(slot, 0n, 0n, 0n, BigInt(now)))
    const n = Number(slot) < 512 ? Number(slot) : 512
    this.svm.setSlotHashes(Array.from({ length: n }, (_, i) => ({ slot: slot - 1n - BigInt(i), hash: slotHash(slot - 1n - BigInt(i)) })) as never)
  }
  /** Slots of about 400 ms. */
  wait(secs: number, slots = BigInt(Math.max(1, Math.round(secs * 2.5)))) { this.time(this.now + secs, this.slot + slots) }
  data(a: Address): Uint8Array | null { const x = this.svm.getAccount(a as never) as { exists: boolean; data: Uint8Array; lamports: bigint }; return x.exists && x.lamports > 0n ? new Uint8Array(x.data) : null }
  sol(a: Address): bigint { return BigInt(this.svm.getBalance(a as never) ?? 0n) }
  put(a: Address, owner: Address, data: Uint8Array, lamports = this.rent(data.length), executable = false) { this.svm.setAccount(at(a, BigInt(data.length), data, owner, lamports, executable)) }

  /** Sends one transaction. Everyone an instruction wants a signature from signs. */
  send(ixs: Instruction[], payer = ixs[0]!.accounts.find((a) => a.signer)!.address): { fail: string | null } & Done {
    const all = [ix.computeLimit(1_400_000), ...ixs], tx = compile(payer, all, { blockhash: this.svm.latestBlockhash(), lastValidBlockHeight: 0n })
    const signed = { ...tx, signatures: Object.fromEntries(Object.keys(tx.signatures).map((a) => [a, bytes(64)])) }
    if (encodeTx(signed as never).length > 1232) throw new Error('transaction too large')
    const r = this.svm.sendTransaction(signed as never), failed = r instanceof FailedTransactionMetadata, meta = failed ? r.meta() : r, logs = meta.logs()
    if (failed) return { fail: why(logs) ?? String(r.err()), cu: Number(meta.computeUnitsConsumed()), logs, events: [] }
    return { fail: null, cu: Number(meta.computeUnitsConsumed()), logs, events: eventsOf(logs) }
  }
  async ok(ixs: Instruction[], label?: string, payer?: Address): Promise<Done> {
    const r = this.send(ixs, payer); if (r.fail) throw new Error(`${label ?? ''} ${r.fail}\n${r.logs.join('\n')}`)
    if (label) this.cu.set(label, [...(this.cu.get(label) ?? []), r.cu])
    return r
  }
  no(ixs: Instruction[], payer?: Address): string { const r = this.send(ixs, payer); return r.fail ?? 'it went through' }

  /* ---- tokens ---- */
  /** Writes a mint with the given extensions, the way the token program would leave it. */
  mint(program: Address = TOKEN, extensions: [type: number, data: Uint8Array][] = [], freeze: Address | null = null): NonNullable<ix.Coin> {
    const m = someone(), base = concat(u32(1), key(this.admin), u64(10n ** 15n), u8(6), u8(1), u32(freeze ? 1 : 0), freeze ? key(freeze) : new Uint8Array(32))
    this.put(m, program, extensions.length ? concat(base, new Uint8Array(83), u8(1), ...extensions.map(([t, d]) => concat(le(t, 2), le(d.length, 2), d))) : base)
    return { mint: m, program }
  }
  async tokens(owner: Address, coin: NonNullable<ix.Coin>) { return pda.tokens(owner, coin.mint, coin.program) }
  async fund(owner: Address, coin: NonNullable<ix.Coin>, amount: bigint) {
    const ata = await this.tokens(owner, coin)
    if (!this.data(ata)) await this.ok([{ programId: ATA_PROGRAM, data: new Uint8Array([1]), accounts: [{ address: this.admin, signer: true, writable: true }, { address: ata, signer: false, writable: true }, { address: owner, signer: false, writable: false }, { address: coin.mint, signer: false, writable: false }, { address: SYSTEM, signer: false, writable: false }, { address: coin.program, signer: false, writable: false }] }])
    if (amount) await this.ok([{ programId: coin.program, data: concat(u8(7), u64(amount)), accounts: [{ address: coin.mint, signer: false, writable: true }, { address: ata, signer: false, writable: true }, { address: this.admin, signer: true, writable: false }] }])
    return ata
  }
  async held(owner: Address, coin: NonNullable<ix.Coin>): Promise<bigint> { const d = this.data(await this.tokens(owner, coin)); return d ? readTokenAccount(d)!.amount : 0n }

  /* ---- jobs ---- */
  draft(o: Partial<Post> = {}): Post {
    return { poster: o.poster ?? this.rich(), nonce: this.nonce++, reward: 5n * SOL, verifyPay: 1_000_000n, commitDeposit: 2_000_000n, deadline: this.now + 86_400, verdictTimeoutSecs: 7200, maxArtifactLen: 1000, checkHash: hashOf('check'), paramsHash: hashOf('params'), metaHash: hashOf('meta'), parent: null, onlyWorker: null, checkData: new Uint8Array(), verifier: STUB, coin: null, ...o }
  }
  async post(o: Partial<Post> = {}): Promise<{ id: Address } & Post> { const d = this.draft(o); await this.ok([await ix.createJob(d)], d.coin ? 'create_job token' : 'create_job'); return { ...d, id: await pda.job(d.poster, d.nonce) } }
  job(id: Address) { return readJob(this.data(id)!) }
  sub(id: Address) { return readSubmission(this.data(id)!) }
  async commit(job: Address, o: { worker?: Address; artifact?: Uint8Array } = {}): Promise<Sub> {
    const worker = o.worker ?? this.rich(), art = o.artifact ?? bytes(20), salt = bytes(32), seq = this.job(job).commitCount, artifactHash = hashOf(art)
    await this.ok([await ix.commit({ worker, job, seq, commitment: commitment({ job, worker, artifactHash, artifactLen: art.length, salt }) })], 'commit')
    return { id: await pda.submission(job, seq), job, seq, worker, artifactHash, artifactLen: art.length, salt }
  }
  revealIx(s: Sub) { return ix.reveal({ worker: s.worker, job: s.job, submission: s.id, artifactHash: s.artifactHash, artifactLen: s.artifactLen, salt: s.salt }) }
  async hand(job: Address, o: { worker?: Address; artifact?: Uint8Array } = {}): Promise<Sub> { const s = await this.commit(job, o); this.wait(1); await this.ok([this.revealIx(s)], 'reveal'); return s }
  async judgeIx(s: Sub, o: { caller?: Address; payee?: Address | null; remaining?: Address[]; witness?: Uint8Array; coin?: ix.Coin; serviceDest?: Address; verifier?: Address; worker?: Address } = {}) {
    const j = this.job(s.job)
    return ix.judge({ caller: o.caller ?? this.rich(), job: s.job, submission: s.id, worker: o.worker ?? s.worker, poster: j.poster, verifier: o.verifier ?? j.verifier, serviceDest: o.serviceDest ?? this.service, payee: o.payee ?? null, coin: o.coin ?? null, remaining: o.remaining ?? [], witness: o.witness })
  }

  /* ---- runners ---- */
  async pool(o: Partial<ix.CreatePoolArgs> = {}) {
    const creator = o.creator ?? this.rich(), nonce = o.nonce ?? this.nonce++
    const a = { slashToPartyBps: 5000, lockAmount: SOL / 10n, challengeSecs: 60, voteSecs: 300, unbondDelaySecs: 360, quorumWeight: SOL / 10n, maxFuel: 10n ** 10n, engineId: hashOf('engine'), coin: null, ...o, creator, nonce }
    await this.ok([await ix.createPool(a)], 'create_pool')
    return { ...a, id: await pda.pool(creator, nonce) }
  }
  async runner(pool: { id: Address; coin: ix.Coin }, amount = SOL): Promise<{ authority: Address; id: Address }> {
    const authority = this.rich(); if (pool.coin) await this.fund(authority, pool.coin, amount)
    await this.ok([await ix.bond({ authority, pool: pool.id, coin: pool.coin, amount })], pool.coin ? 'bond token' : 'bond')
    return { authority, id: await pda.runner(pool.id, authority) }
  }
  bondOf(id: Address) { return readRunner(this.data(id)!) }
  poolOf(id: Address) { return readPool(this.data(id)!) }
  configOf(id: Address) { return readConfig(this.data(id)!) }
  voteOf(id: Address) { return readVote(this.data(id)!) }
  async att(sub: Address) { const d = this.data(await pda.attestation(sub)); return d ? readAttestation(d) : null }
  /** A claim about a revealed submission, with the digest that belongs to it. */
  claim(s: Sub, v: Partial<Claimed> = {}): { claim: Claimed; digest: Hex32 } {
    const status = v.status ?? 1, claim = { status, reason: status === 1 ? 0 : 1, score: 0n, units: 1000n, outputHash: H, ...v }, j = this.job(s.job), x = this.sub(s.id)
    return { claim, digest: digestOf(j.checkHash, inputHash(j.paramsHash, x.artifactHash, x.seed), claim) }
  }
  async replayJob(pool: Address, o: Partial<Post> = {}) { return this.post({ verifier: REPLAY_VERIFIER, checkData: packReplayCheck({ pool, fuelLimit: 10n ** 9n }), ...o }) }
  /** The runner whose claim stands, as an authority. */
  async standing(sub: Address): Promise<Address | null> {
    const a = await this.att(sub); if (!a) return null
    const c = a.state === ATT.final ? (a.finalSide === 2 ? a.challenge : a.proposed) : a.state === ATT.proposed && this.now >= a.challengeEndsAt ? a.proposed : null
    const d = c && this.data(c.runner); return d ? readRunner(d).authority : null
  }
}
export { ATT, CORE, REPLAY_VERIFIER, STATE_VERIFIER, TOKEN, TOKEN_2022, ix, pda }

const seen = new Map<Address, Address>()
for (const id of [CORE, STATE_VERIFIER, REPLAY_VERIFIER, STUB]) seen.set(id, await pda.programData(id))
export const dataOf = (id: Address) => seen.get(id)!
export const slotHash = (slot: bigint) => address(unbase58(address(new Uint8Array(Buffer.from(hashOf(`slot ${slot}`), 'hex')))))

/** Name of the first program error in the log. Anchor's own errors come out by their name, others as the runtime says them. */
function why(logs: string[]): string | null {
  for (const l of logs) {
    const own = /^Program (\w+) failed: custom program error: 0x([0-9a-f]+)$/.exec(l)
    if (own) { const code = parseInt(own[2]!, 16), name = errorName(own[1]!, code); if (name) return name; const a = logs.map((x) => /Error Code: (\w+)/.exec(x)).find(Boolean); return a ? a[1]! : `custom ${code}` }
    const other = /^Program \w+ failed: (.*)$/.exec(l); if (other) return other[1]!
  }
  return null
}
