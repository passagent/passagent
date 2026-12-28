/**
 * Writes a program into a half written account (a "buffer" of the loader) at a pace a public node allows, and only the parts that are missing.
 * `solana program deploy` sends everything at once. A public node answers that with "too many requests" and shuts the address out, so nothing gets through.
 * After this it finds the buffer complete and only has to take the last step.
 */
import { base64, concat, key, u32, u64 } from '../packages/sdk/src/bytes.ts'
import { computeLimit, computePrice } from '../packages/sdk/src/ix.ts'
import { LOADER, SYSTEM } from '../packages/sdk/src/programs.ts'
import { getAccount, type Rpc } from '../packages/sdk/src/rpc.ts'
import { Sender, pause } from '../packages/sdk/src/send.ts'
import { MAX_TX_BYTES, compile, encodeTx, keySigner, type Lifetime } from '../packages/sdk/src/tx.ts'
import type { Instruction } from '../packages/sdk/src/types.ts'

/** Bytes in front of the code in a buffer: kind, whether there is an authority, the authority. */
const HEAD = 37, PART = 930
export interface FillOptions { rpc: Rpc; /** The same node, for the parts: says at once when it is asked too often. */ quick: Rpc; /** Both 64 bytes. */ payer: Uint8Array; buffer: Uint8Array; code: Uint8Array; /** Millionths of a lamport per unit. */ price: bigint; /** Milliseconds between two transactions. */ paceMs: number; say: (t: string) => void }

export async function fill(o: FillOptions): Promise<void> {
  const payer = await keySigner(o.payer), buffer = await keySigner(o.buffer), send = new Sender(o.rpc), { code } = o
  const patient = async <T>(f: () => Promise<T>): Promise<T> => { for (let i = 0; ; i++) try { return await f() } catch (e) { if (i > 9) throw e; await pause(2000 + i * 1500) } }
  const w = (address: string) => ({ address, signer: false, writable: true }), me = { address: payer.address, signer: true, writable: false }, look = () => patient(() => getAccount(o.rpc, buffer.address))
  let there = await look()
  if (there && (there.owner !== LOADER || there.data.length !== HEAD + code.length)) throw new Error(`the account ${buffer.address} was begun for another build. Take its money back first: solana program close ${buffer.address}`)
  if (!there) {
    // what the finished program needs, which is a little more than the buffer does: the loader passes it on
    const lamports = BigInt(await patient(() => o.rpc<number>('getMinimumBalanceForRentExemption', [45 + code.length])))
    const make: Instruction = { programId: SYSTEM, accounts: [{ address: payer.address, signer: true, writable: true }, { address: buffer.address, signer: true, writable: true }], data: concat(u32(0), u64(lamports), u64(BigInt(HEAD + code.length)), key(LOADER)) }
    await send.send({ address: payer.address, signTransaction: async (tx) => buffer.signTransaction(await payer.signTransaction(tx)) }, [make, { programId: LOADER, accounts: [w(buffer.address), { ...me, signer: false }], data: u32(0) }])
    there = await look()
  }
  const parts = Array.from({ length: Math.ceil(code.length / PART) }, (_, i) => i * PART), missing = () => parts.filter((at) => { const now = there?.data.subarray(HEAD + at, HEAD + at + PART), want = code.subarray(at, at + PART); return !now || now.length !== want.length || want.some((b, i) => now[i] !== b) })
  let life: { v: Lifetime; at: number } | null = null, still = 0
  for (let open = missing(); open.length;) {
    o.say(`${parts.length - open.length} of ${parts.length} parts are written`); let slow = 0
    const out: Promise<unknown>[] = [], asked = open.length
    for (const at of open) {
      if (!life || Date.now() - life.at > 25_000) life = { v: await patient(() => send.life()), at: Date.now() }
      const bytes = code.subarray(at, at + PART), tx = encodeTx(compile(payer.address, [computeLimit(6000), computePrice(o.price), { programId: LOADER, accounts: [w(buffer.address), me], data: concat(u32(1), u32(at), u64(BigInt(bytes.length)), bytes) }], life.v))
      if (tx.length > MAX_TX_BYTES) throw new Error('a part does not fit into a transaction')
      const signed = base64(await payer.signTransaction(tx)); out.push(o.quick('sendTransaction', [signed, { encoding: 'base64', skipPreflight: true, maxRetries: 5 }]).catch(() => { slow = 11_000 }))
      // what is sent while the node is closed counts as well, so then there is a real rest. The part comes again in the next round
      await pause(o.paceMs); if (slow) { slow = 0; await pause(11_000) }
    }
    await Promise.all(out); let before = asked
    // what was sent last needs a moment. Whatever is not there by then is sent again
    for (let i = 0; i < 6; i++) { await pause(o.paceMs < 50 ? 500 : 4000); there = await look(); open = missing(); if (!open.length || (i && open.length === before)) break; before = open.length }
    still = open.length < asked ? 0 : still + 1; if (still > 4) throw new Error('nothing that was sent arrived')
  }
  o.say(`all ${parts.length} parts are written`)
}
