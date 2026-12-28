/**
 * Wallet connection over Wallet Standard. Real, and independent of the job system.
 * The utility developer reads `useWallet()` and passes `session` to the adapter: it carries the wallet and the account, and with them
 * the `solana:signTransaction`, `solana:signAndSendTransaction` and `solana:signMessage` features.
 */
import { useSyncExternalStore } from 'react'
import { getWallets } from '@wallet-standard/app'
import type { Wallet, WalletAccount } from '@wallet-standard/base'
import type { StandardConnectFeature, StandardDisconnectFeature, StandardEventsFeature } from '@wallet-standard/features'
import { CONFIG } from '../config'

export interface WalletSession { wallet: Wallet; account: WalletAccount; address: string }
export type WalletError = 'rejected' | 'no-account' | 'wrong-network' | 'failed'
export interface WalletState {
  status: 'idle' | 'restoring' | 'connecting' | 'connected' | 'error'
  wallets: readonly Wallet[]; pending: string | null; error: WalletError | null; session: WalletSession | null; last: string | null
  balance: { state: 'idle' | 'loading' | 'ready' | 'error'; lamports: number | null }
  open: boolean
}
const LAST = 'last-wallet'
const read = () => { try { return localStorage.getItem(LAST) } catch { return null } }
const write = (v: string | null) => { try { if (v) localStorage.setItem(LAST, v); else localStorage.removeItem(LAST) } catch { /* storage may be blocked */ } }

let state: WalletState = { status: 'idle', wallets: [], pending: null, error: null, session: null, last: read(), balance: { state: 'idle', lamports: null }, open: false }
const subs = new Set<() => void>()
const set = (p: Partial<WalletState>) => { state = { ...state, ...p }; subs.forEach((f) => f()) }

const registry = getWallets()
const usable = (w: Wallet) => w.chains.some((c) => c.startsWith('solana:')) && 'standard:connect' in w.features
let off: (() => void) | null = null, attempt = 0, tried = false

function refresh() {
  set({ wallets: registry.get().filter(usable) })
  const last = state.last
  if (!tried && last && state.status === 'idle') {
    const w = state.wallets.find((x) => x.name === last)
    if (w) { tried = true; void connect(w, true) }
  }
}
registry.on('register', refresh); registry.on('unregister', refresh)

function adopt(wallet: Wallet, accounts: readonly WalletAccount[]): boolean {
  const own = accounts.filter((a) => a.chains.some((c) => c.startsWith('solana:')))
  if (!own.length) { set({ status: 'error', error: 'no-account', session: null, pending: null }); return false }
  const account = own.find((a) => a.chains.includes(CONFIG.chain))
  if (!account) { set({ status: 'error', error: 'wrong-network', session: null, pending: null }); return false }
  set({ status: 'connected', error: null, pending: null, session: { wallet, account, address: account.address }, last: wallet.name })
  write(wallet.name); void readBalance()
  return true
}

export async function connect(wallet: Wallet, silent = false) {
  const n = ++attempt
  set({ status: silent ? 'restoring' : 'connecting', pending: wallet.name, error: null })
  try {
    const { accounts } = await (wallet.features as StandardConnectFeature)['standard:connect'].connect(silent ? { silent: true } : undefined)
    if (n !== attempt) return
    if (silent && !accounts.length) { set({ status: 'idle', pending: null }); return }
    if (!adopt(wallet, accounts)) return
    off?.()
    const ev = (wallet.features as Partial<StandardEventsFeature>)['standard:events']
    off = ev?.on('change', (p) => { if (!p.accounts || state.session?.wallet !== wallet) return; if (p.accounts.length) adopt(wallet, p.accounts); else drop() }) ?? null
  } catch (e) {
    if (n !== attempt) return
    if (silent) { set({ status: 'idle', pending: null }); return }
    const m = String((e as Error)?.message ?? e).toLowerCase(), code = (e as { code?: number })?.code
    set({ status: 'error', pending: null, error: code === 4001 || /reject|denied|cancel|declin|closed/.test(m) ? 'rejected' : 'failed' })
  }
}
export function cancel() { attempt++; set({ status: 'idle', pending: null, error: null }) }
function drop() { off?.(); off = null; set({ status: 'idle', session: null, error: null, pending: null, balance: { state: 'idle', lamports: null } }) }
export async function disconnect() {
  const w = state.session?.wallet
  drop(); write(null); set({ last: null })
  try { await (w?.features as Partial<StandardDisconnectFeature> | undefined)?.['standard:disconnect']?.disconnect() } catch { /* the site has already let go of it */ }
}
export async function readBalance() {
  const address = state.session?.address; if (!address) return
  set({ balance: { state: 'loading', lamports: state.balance.lamports } })
  try {
    const r = await fetch(CONFIG.rpcUrl || `${CONFIG.apiBase}/v1/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [address, { commitment: 'confirmed' }] }), signal: AbortSignal.timeout(9000) })
    const j = (await r.json()) as { result?: { value: number } }
    if (state.session?.address !== address) return
    if (!r.ok || typeof j.result?.value !== 'number') throw new Error('rpc')
    set({ balance: { state: 'ready', lamports: j.result.value } })
  } catch { if (state.session?.address === address) set({ balance: { state: 'error', lamports: null } }) }
}
export const openWallet = (open = true) => set({ open, ...(open && state.status === 'error' ? { status: 'idle' as const, error: null } : {}) })
export const walletNow = () => state
export const useWallet = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => state)
export const short = (a: string, n = 4) => `${a.slice(0, n)}…${a.slice(-n)}`
refresh()
