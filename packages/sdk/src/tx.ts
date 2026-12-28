/** From instructions to the bytes a wallet signs and a node takes. Version 0 transactions without lookup tables. */
import { getCompiledTransactionMessageDecoder, AccountRole, appendTransactionMessageInstructions, compileTransaction, createKeyPairFromBytes, createKeyPairFromPrivateKeyBytes, createTransactionMessage, getAddressFromPublicKey, getSignatureFromTransaction, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Address as KitAddress, type Blockhash, type Transaction } from '@solana/kit'
import { base58 } from './bytes.ts'
import type { Address, Instruction, Signature } from './types.ts'

export interface Lifetime { blockhash: string; lastValidBlockHeight: bigint }
/** The most bytes a transaction may have on the wire. */
export const MAX_TX_BYTES = 1232

export function compile(payer: Address, instructions: Instruction[], life: Lifetime): Transaction {
  const ixs = instructions.map((i) => ({
    programAddress: i.programId as KitAddress, data: i.data,
    accounts: i.accounts.map((a) => ({ address: a.address as KitAddress, role: a.signer ? (a.writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : a.writable ? AccountRole.WRITABLE : AccountRole.READONLY })),
  }))
  return compileTransaction(pipe(createTransactionMessage({ version: 0 }), (m) => setTransactionMessageFeePayer(payer as KitAddress, m), (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: life.blockhash as Blockhash, lastValidBlockHeight: life.lastValidBlockHeight }, m), (m) => appendTransactionMessageInstructions(ixs, m)))
}
/** With empty signatures where nobody has signed yet, which is the form wallets take. */
export const encodeTx = (t: Transaction): Uint8Array => new Uint8Array(getTransactionEncoder().encode(t))
export const decodeTx = (b: Uint8Array): Transaction => getTransactionDecoder().decode(b)
export const sizeOf = (payer: Address, instructions: Instruction[]) => encodeTx(compile(payer, instructions, { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 0n })).length

/** Someone who can sign: a key pair in memory, or a wallet behind the same two members. */
export interface Signer { address: Address; /** Takes a transaction in wire form and gives it back signed. */ signTransaction(tx: Uint8Array): Promise<Uint8Array> }
/** From the 64 bytes of a Solana key file, or from the 32 secret ones. */
export async function keySigner(bytes: Uint8Array): Promise<Signer> {
  const pair = bytes.length === 32 ? await createKeyPairFromPrivateKeyBytes(bytes) : await createKeyPairFromBytes(bytes)
  return { address: await getAddressFromPublicKey(pair.publicKey), signTransaction: async (tx) => encodeTx(await partiallySignTransaction([pair], decodeTx(tx))) }
}
/** The id of a signed transaction. */
export const signatureOf = (tx: Uint8Array): Signature => { const t = decodeTx(tx); try { return getSignatureFromTransaction(t) } catch { throw new Error('the transaction is not signed') } }
export const isSignature = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s) && s !== base58(new Uint8Array(64))
/** The program that the instruction with this number calls. */
export function programAt(tx: Uint8Array, index: number): Address | null {
  try { const m = getCompiledTransactionMessageDecoder().decode(decodeTx(tx).messageBytes) as unknown as { staticAccounts: Address[]; instructions: { programAddressIndex: number }[] }, i = m.instructions[index]; return i ? m.staticAccounts[i.programAddressIndex] ?? null : null } catch { return null }
}
