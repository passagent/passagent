// The few questions the site has for a Solana node, passed on to the node of the settings, so that its address, which may hold a key, stays here.
import { type Rpc, RpcError } from 'escrow-sdk/rpc'

export const METHODS = new Set(['getLatestBlockhash', 'sendTransaction', 'simulateTransaction', 'getSignatureStatuses', 'getAccountInfo', 'getMultipleAccounts', 'getSlot', 'getBalance', 'getTokenAccountsByOwner', 'getMinimumBalanceForRentExemption', 'getFeeForMessage', 'getBlockHeight', 'getTransaction', 'getRecentPrioritizationFees'])
/** The code of an answer that no node gave. Goes out with status 503, so that whoever asked can tell it from a no and asks again. */
export const NO_NODE = -32000
export const MAX_QUESTION = 65_536, MAX_BATCH = 10
type Reply = { jsonrpc: '2.0'; id: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } }
export type Question = { id?: unknown; method?: unknown; params?: unknown }
/** The questions of a body, or null when it holds none. */
export function questions(body: Uint8Array): { list: Question[]; batch: boolean } | null {
  let j: unknown; try { j = JSON.parse(Buffer.from(body).toString('utf8')) } catch { return null }
  const batch = Array.isArray(j), list = (batch ? j : [j]) as Question[]
  return list.length && list.length <= MAX_BATCH && list.every((x) => typeof x === 'object' && x !== null) ? { list, batch } : null
}
export async function answer(rpc: Rpc, q: Question, sent: () => void): Promise<Reply> {
  const id = typeof q.id === 'string' || typeof q.id === 'number' ? q.id : null, no = (code: number, message: string, data?: unknown): Reply => ({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } })
  if (typeof q.method !== 'string' || !METHODS.has(q.method)) return no(-32601, 'This method is not available here.')
  if (q.params !== undefined && !Array.isArray(q.params)) return no(-32602, 'params has to be a list.')
  try { const result = await rpc(q.method, (q.params as unknown[] | undefined) ?? []); if (q.method === 'sendTransaction') sent(); return { jsonrpc: '2.0', id, result: result ?? null } } catch (e) { return e instanceof RpcError ? no(e.code, e.message, e.data) : no(NO_NODE, 'No Solana node answers right now.') }
}
