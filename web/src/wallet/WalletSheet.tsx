/** The wallet sheet. It rises from the bottom edge, installed wallets first, and folds into a slim bar once connected. */
import { useEffect, useRef } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUpRight, Check, Copy, LogOut, RotateCcw, Wallet as WalletIcon, X } from 'lucide'
import { CONFIG } from '../config'
import { explorer } from '../lib/explorer'
import { Icon } from '../ui/bits'
import { useCopy } from '../ui/Copy'
import { cancel, connect, disconnect, openWallet, readBalance, short, useWallet, type WalletError } from './store'
import { KNOWN } from './wallets'
import './wallet.css'

const SAY: Record<WalletError, [string, string]> = {
  rejected: ['Request declined', 'Nothing was shared. Pick a wallet to try again.'],
  'no-account': ['No Solana account', 'Add a Solana account in the wallet, then connect again.'],
  'wrong-network': ['Wrong network', 'Switch the wallet to Solana mainnet, then connect again.'],
  failed: ['The wallet did not answer', 'Unlock it and try again.'],
}
const phone = () => /iphone|ipad|android/i.test(navigator.userAgent)
export const sol = (l: number) => (l / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 })

export function WalletButton() {
  const w = useWallet()
  return w.session
    ? <button className="btn btn-soft btn-s wallet-on" onClick={() => openWallet()} aria-label={`Wallet ${w.session.address}`}><img src={w.session.wallet.icon} alt="" width="20" height="20" /><span className="mono">{short(w.session.address)}</span></button>
    : <button className="btn btn-soft btn-s" onClick={() => openWallet()}><Icon icon={WalletIcon} size={18} />{w.status === 'restoring' ? 'Connecting' : 'Connect'}</button>
}

export function WalletSheet() {
  const w = useWallet(), ref = useRef<HTMLDialogElement>(null), [done, copy] = useCopy()
  useEffect(() => {
    const d = ref.current; if (!d) return
    if (w.open && !d.open) d.showModal()
  }, [w.open])
  // a finished connection shows for a moment, then the sheet leaves
  const was = useRef(w.session?.address)
  useEffect(() => {
    const now = w.session?.address
    if (now && now !== was.current && w.open) { const t = setTimeout(() => openWallet(false), 1500); was.current = now; return () => clearTimeout(t) }
    was.current = now
  }, [w.session?.address, w.open])
  const close = () => { if (w.status === 'connecting') cancel(); openWallet(false) }
  const found = [...w.wallets].sort((a, b) => Number(b.name === w.last) - Number(a.name === w.last))
  const more = KNOWN.filter((k) => !found.some((f) => f.name.toLowerCase().startsWith(k.name.split(' ')[0]!.toLowerCase())))
  const mobile = phone(), here = location.href, busy = w.status === 'connecting'
  return (
    <dialog ref={ref} className="wsheet-dialog" aria-label={w.session ? 'Your wallet' : 'Connect a wallet'} onCancel={(e) => { e.preventDefault(); close() }} onClick={(e) => { if (e.target === e.currentTarget) close() }}>
      <AnimatePresence onExitComplete={() => ref.current?.close()}>
        {w.open && (
          <motion.div className="wsheet" key="sheet" initial={{ y: '102%' }} animate={{ y: 0 }} exit={{ y: '102%' }} transition={{ type: 'spring', stiffness: 420, damping: 40 }} drag="y" dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0.04, bottom: 0.7 }} onDragEnd={(_, i) => { if (i.offset.y > 90 || i.velocity.y > 600) close() }}>
            <div className="wsheet-grab" />
            <button className="icon-btn wsheet-x" onClick={close} aria-label="Close"><Icon icon={X} /></button>
            {w.session ? (
              <div className="wbar">
                <img src={w.session.wallet.icon} alt="" width="48" height="48" />
                <div><b>{w.session.wallet.name}</b><span className="mono">{short(w.session.address, 6)}</span></div>
                <div className="wbar-sol"><b className="num">{w.balance.state === 'ready' ? `${sol(w.balance.lamports!)} SOL` : w.balance.state === 'error' ? 'Balance unavailable' : 'Reading balance'}</b>
                  {w.balance.state === 'error' ? <button onClick={() => void readBalance()}><Icon icon={RotateCcw} size={15} />Try again</button> : <span>Solana mainnet</span>}</div>
                <div className="wbar-row">
                  <button className="btn btn-soft btn-s" onClick={() => void copy(w.session!.address)}><Icon icon={done ? Check : Copy} size={17} />{done ? 'Copied' : 'Copy address'}</button>
                  <a className="btn btn-soft btn-s" href={explorer('account', w.session.address)} target="_blank" rel="noreferrer">Explorer<Icon icon={ArrowUpRight} size={17} /></a>
                  <button className="btn btn-soft btn-s" onClick={() => { void disconnect(); setTimeout(() => ref.current?.querySelector<HTMLElement>('.wchips button, .wchips a')?.focus(), 60) }}><Icon icon={LogOut} size={17} />Disconnect</button>
                </div>
              </div>
            ) : (
              <>
                <h2>{busy ? `Approve in ${w.pending}` : 'Connect a wallet'}</h2>
                <p className="wsheet-sub" role="status">{w.error ? <><b>{SAY[w.error][0]}.</b> {SAY[w.error][1]}</> : busy ? 'The wallet has opened a request.' : 'It shows your address. Every payment asks again.'}</p>
                {found.length > 0 && <><h3>Detected</h3><ul className="wchips">{found.map((x) => (
                  <li key={x.name} data-state={busy ? (w.pending === x.name ? 'on' : 'off') : undefined}><button disabled={busy && w.pending !== x.name} onClick={() => { if (!busy) void connect(x) }}><span className="wchip"><img src={x.icon} alt="" /><i /></span><b>{x.name}</b><small>{x.name === w.last ? 'Last used' : 'Installed'}</small></button></li>))}</ul></>}
                {busy ? <button className="btn btn-soft btn-s wsheet-cancel" onClick={cancel}>Cancel</button> : <>
                  <h3>{found.length ? 'More wallets' : mobile ? `Open ${CONFIG.name} in your wallet app` : 'Get a Solana wallet'}</h3>
                  <ul className="wchips">{more.map((k) => { const inApp = mobile && k.phone; return (
                    <li key={k.name}><a href={inApp ? k.phone!(here, location.origin) : k.get} target={inApp ? undefined : '_blank'} rel="noreferrer"><span className="wchip"><img src={k.icon} alt="" /></span><b>{k.name}</b><small>{inApp ? 'Open' : 'Install'}</small></a></li>) })}</ul></>}
              </>)}
          </motion.div>)}
      </AnimatePresence>
    </dialog>
  )
}
