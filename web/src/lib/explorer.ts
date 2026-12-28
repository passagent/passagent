import { CONFIG } from '../config'

const NET: Record<string, string> = { 'solana:devnet': '?cluster=devnet', 'solana:testnet': '?cluster=testnet', 'solana:localnet': '?cluster=custom' }
/** The page of an address or a transaction in the block explorer, on the network of this site. */
export const explorer = (kind: 'account' | 'tx', id: string) => `${CONFIG.explorer}/${kind}/${id}${NET[CONFIG.chain] ?? ''}`
