/** Sends transactions: asks the node what would happen, sets the limits, has them signed, sends them again until they are in. */
import { base64, unbase64 } from './bytes.ts'
import { eventsOf, type ProgramEvent } from './events.ts'
import { Fail, failOf, walletFail } from './fail.ts'
import { computeLimit, computePrice } from './ix.ts'
import { MAX_TX_BYTES, compile, encodeTx, programAt, signatureOf, sizeOf, type Lifetime, type Signer as One } from './tx.ts'
import { RpcDown, RpcError, type Rpc } from './rpc.ts'
import type { Address, Instruction, Signature } from './types.ts'

/** Signs transactions. `signTransactions` is there when several can be signed at one request. */
export interface Signer extends One { signTransactions?(txs: Uint8Array[]): Promise<Uint8Array[]> }
export interface Simulated { units: number; logs: string[]; events: ProgramEvent[]; /** Accounts asked for, as they would be afterwards. */ after: (Uint8Array | null)[] }
export type Tell = (phase: 'preparing' | 'awaiting_signature' | 'sending' | 'confirming' | 'waiting' | 'uploading', signature?: Signature | null) => void
export interface Sent { signature: Signature; events: ProgramEvent[] }

export const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((done, no) => {
  if (signal?.aborted) return no(new Fail('aborted'))
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); done() }, ms), stop = () => { clearTimeout(t); no(new Fail('aborted')) }
  signal?.addEventListener('abort', stop, { once: true })
})
/** By then no node takes a transaction any more that was signed at the start. */
const GONE_MS = 90_000
/** The most a transaction may offer on top of the network's own price, in lamports. */
const MAX_TIP = 20_000

export class Sender {
  rpc: Rpc; every: number; private tip: { at: number; price: bigint } | null = null
  constructor(rpc: Rpc, every = 900) { this.rpc = rpc; this.every = every }
  async life(): Promise<Lifetime> { const v = (await this.rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value; return { blockhash: v.blockhash, lastValidBlockHeight: BigInt(v.lastValidBlockHeight) } }
  slot = (): Promise<number> => this.rpc('getSlot', [{ commitment: 'confirmed' }])
  /** What others paid lately, in millionths of a lamport per unit. Zero when it is quiet. */
  async price(): Promise<bigint> {
    if (this.tip && Date.now() - this.tip.at < 20_000) return this.tip.price
    let price = 0n
    try { const l = ((await this.rpc('getRecentPrioritizationFees', [])) as { prioritizationFee: number }[]).map((x) => x.prioritizationFee).sort((a, b) => a - b); price = BigInt(Math.round(l[Math.floor(l.length * 0.6)] ?? 0)) } catch { /* then without */ }
    this.tip = { at: Date.now(), price }; return price
  }
  async budget(units: number): Promise<Instruction[]> { const limit = Math.min(1_400_000, units), most = BigInt(Math.floor((MAX_TIP * 1_000_000) / limit)), p = await this.price(), price = p > most ? most : p; return [computeLimit(limit), ...(price > 0n ? [computePrice(price)] : [])] }
  /** Lamports a transaction of about this many units costs, with one signature. */
  async cost(units: number): Promise<bigint> { const p = await this.price(), tip = (p * BigInt(units) + 999_999n) / 1_000_000n; return 5000n + (tip > BigInt(MAX_TIP) ? BigInt(MAX_TIP) : tip) }

  async simulate(payer: Address, ixs: Instruction[], after: Address[] = []): Promise<Simulated> {
    const tx = encodeTx(compile(payer, [computeLimit(1_400_000), ...ixs], { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 0n }))
    if (tx.length > MAX_TX_BYTES) throw new Fail('simulation_failed', 'This does not fit into one transaction.', { retryable: false })
    const v = (await this.rpc('simulateTransaction', [base64(tx), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', ...(after.length ? { accounts: { encoding: 'base64', addresses: after } } : {}) }])).value
    if (v.err) throw failOf(v.err, v.logs ?? [])
    return { units: Number(v.unitsConsumed ?? 200_000), logs: v.logs ?? [], events: eventsOf(v.logs ?? []), after: after.map((_, i) => { const a = v.accounts?.[i]; return a ? unbase64(a.data[0]) : null }) }
  }
  /** The transaction as it will be sent, without signatures. `units` when they are known already. */
  async build(payer: Address, ixs: Instruction[], units: number, life?: Lifetime): Promise<{ tx: Uint8Array; life: Lifetime }> { const l = life ?? (await this.life()); return { tx: encodeTx(compile(payer, [...(await this.budget(units)), ...ixs], l)), life: l } }
  async sign(signer: Signer, txs: Uint8Array[]): Promise<Uint8Array[]> {
    try { const out = txs.length > 1 && signer.signTransactions ? await signer.signTransactions(txs) : await txs.reduce<Promise<Uint8Array[]>>(async (l, t) => [...(await l), await signer.signTransaction(t)], Promise.resolve([])); if (out.length !== txs.length) throw new Error('not all were signed'); return out } catch (e) { throw walletFail(e) }
  }
  /** One transaction from start to end. */
  async send(signer: Signer, ixs: Instruction[], tell: Tell = () => {}, signal?: AbortSignal, sent: (s: Signature) => void = () => {}, insist = false): Promise<Sent> {
    tell('preparing'); const sim = await this.simulate(signer.address, ixs), { tx, life } = await this.build(signer.address, ixs, Math.ceil(sim.units * 1.2) + 3000)
    if (signal?.aborted) throw new Fail('aborted')
    tell('awaiting_signature'); const [signed] = await this.sign(signer, [tx])
    return { signature: await this.push(signed!, life, tell, sent, insist), events: sim.events }
  }
  /** Sends what is signed, again and again, until it is confirmed or can no longer be. `insist`: also when no node takes it at first. */
  async push(tx: Uint8Array, life: Lifetime, tell: Tell = () => {}, sent: (s: Signature) => void = () => {}, insist = false): Promise<Signature> {
    const signature = signatureOf(tx), wire = base64(tx), out = () => this.rpc('sendTransaction', [wire, { encoding: 'base64', skipPreflight: true, maxRetries: 0 }])
    tell('sending', signature)
    try { await out() } catch (e) { if (e instanceof RpcError && !/already.*processed/i.test(e.message)) throw failOf(e.data?.err ?? e.message, e.data?.logs ?? []); if (!(e instanceof RpcError) && !(insist && e instanceof RpcDown)) throw e }
    let heard = Date.now(); sent(signature); tell('confirming', signature); /** One at a time: a node that is asked too often lets the last one wait. */ let going = false
    for (let n = 1; ; n++) {
      await pause(this.every)
      let s: { err: unknown; confirmationStatus: string } | null = null
      try { s = (await this.rpc('getSignatureStatuses', [[signature]])).value[0]; heard = Date.now() } catch (e) { if (Date.now() - heard > GONE_MS) throw e }
      if (s?.err) throw await this.reason(signature, s.err, tx)
      if (s && s.confirmationStatus !== 'processed') return signature
      if (s) continue
      if (n % 3 === 0 && !going) { going = true; void out().catch(() => {}).finally(() => { going = false }) }
      if (n % 5 === 0) {
        const height = await this.rpc<number>('getBlockHeight', [{ commitment: 'confirmed' }]).catch(() => 0)
        if (BigInt(height) > life.lastValidBlockHeight) {
          // one last look: it may have landed in the last block that took it
          const last = (await this.rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]).catch(() => null))?.value?.[0]
          if (last && !last.err) return signature
          throw last?.err ? await this.reason(signature, last.err, tx) : new Fail('blockhash_expired')
        }
      }
    }
  }
  /** Why a transaction that is in did nothing. The log says it best; where a node does not hand it out, the number and the program called have to do. */
  private async reason(signature: Signature, err: unknown, tx: Uint8Array): Promise<Fail> {
    const t = await this.rpc('getTransaction', [signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]).catch(() => null), logs: string[] = t?.meta?.logMessages ?? []
    const [index, what] = (err as { InstructionError?: [number, { Custom?: number }] })?.InstructionError ?? [], program = typeof index === 'number' ? programAt(tx, index) : null
    return failOf(err, logs.length || !program || typeof what?.Custom !== 'number' ? logs : [`Program ${program} failed: custom program error: 0x${what.Custom.toString(16)}`])
  }
  /** Splits a list of steps into transactions that fit. A step is never cut. */
  pack(payer: Address, steps: Instruction[][], most = 8): Instruction[][][] {
    const out: Instruction[][][] = []; let now: Instruction[][] = []
    const fits = (l: Instruction[][]) => { try { return sizeOf(payer, [computeLimit(1), computePrice(1n), ...l.flat()]) <= MAX_TX_BYTES } catch { return false } }
    for (const s of steps) { if (now.length && (now.length >= most || !fits([...now, s]))) { out.push(now); now = [] } now.push(s) }
    if (now.length) out.push(now)
    return out
  }
}
