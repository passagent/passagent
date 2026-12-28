import { SITE } from './site'

/** Everything that changes between names, networks and accounts. Nothing else in the site repeats these values. */
export const CONFIG = {
  /** Name and ticker, from src/site.ts. */
  name: SITE.name,
  symbol: SITE.symbol,
  // The token's address and the X account are not here: the server shows both, together, once the token is out (`getProtocol()`).
  /** Full URL of the public repository. Empty: the link stays out. */
  repoUrl: 'https://github.com/passagent/passagent',
  /** Wallet Standard chain id. It has to be the network the server works on. */
  chain: (import.meta.env.VITE_CHAIN ?? 'solana:mainnet') as 'solana:mainnet' | 'solana:devnet' | 'solana:testnet' | 'solana:localnet',
  /** A Solana node of one's own. Empty: the server passes the questions on. */
  rpcUrl: (import.meta.env.VITE_RPC_URL ?? '') as string,
  explorer: 'https://solscan.io',
  /** Base of the API. */
  apiBase: (import.meta.env.VITE_API_BASE ?? '/api') as string,
}
