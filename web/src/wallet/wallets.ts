/** Wallets offered when they are not installed. Installed ones are found through Wallet Standard and need no entry here. */
export interface Known { name: string; icon: string; get: string; /** Opens this page inside the wallet's own phone browser. Only formats the wallet documents. */ phone?: (url: string, origin: string) => string }
const e = encodeURIComponent, at = (f: string) => `${import.meta.env.BASE_URL}wallets/${f}`
export const KNOWN: Known[] = [
  { name: 'Phantom', icon: at('phantom.svg'), get: 'https://phantom.com/download', phone: (u, o) => `https://phantom.app/ul/browse/${e(u)}?ref=${e(o)}` },
  { name: 'Solflare', icon: at('solflare.svg'), get: 'https://solflare.com/download', phone: (u, o) => `https://solflare.com/ul/v1/browse/${e(u)}?ref=${e(o)}` },
  { name: 'Backpack', icon: at('backpack.png'), get: 'https://backpack.app/downloads' },
  { name: 'OKX Wallet', icon: at('okx.png'), get: 'https://www.okx.com/web3' },
  { name: 'MetaMask', icon: at('metamask.svg'), get: 'https://metamask.io/download', phone: (u) => `https://link.metamask.io/dapp/${u.replace(/^https?:\/\//, '')}` },
  { name: 'Coinbase Wallet', icon: at('coinbase.svg'), get: 'https://www.coinbase.com/wallet/downloads', phone: (u) => `https://go.cb-w.com/dapp?cb_url=${e(u)}` },
  { name: 'Trust Wallet', icon: at('trust.svg'), get: 'https://trustwallet.com/download', phone: (u) => `https://link.trustwallet.com/open_url?coin_id=501&url=${e(u)}` },
]
