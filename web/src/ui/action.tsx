/**
 * One button for everything that needs a signature. It draws every phase of `ActionProgress`, the costs from a quote, and every named error of docs/INTERFACE.md section 6,
 * so the utility only has to report them.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { LoaderCircle } from 'lucide'
import type { ActionError, ActionOptions, ActionProgress, ActionResult, FieldError, Quote } from '../adapter/types'
import { openWallet, useWallet, type WalletSession } from '../wallet/store'
import { Icon } from './bits'
import { MoneyText } from './money'
import { toast } from './toast'

/** Our words for the codes we know. Anything else shows the text the adapter sends. */
const SAY: Record<string, string> = {
  wallet_not_connected: 'Connect a wallet first.', wallet_rejected: 'You declined the request. Nothing changed.', wallet_unsupported: 'This wallet cannot sign on Solana. Try another one.', wrong_network: 'Your wallet is on another network. Switch it to Solana mainnet.',
  insufficient_funds: 'This wallet does not hold enough for the amounts above.', blob_too_large: 'The file is over the size limit.', blob_upload_failed: 'The upload did not finish. Try again.', blob_missing: 'A file this step needs cannot be reached right now.', hash_mismatch: 'The file does not match its hash, so it was not used.',
  simulation_failed: 'Solana would refuse this transaction, so it was not sent.', blockhash_expired: 'The transaction was not confirmed in time. Try again.', reveal_window_closed: 'The window to show your work has closed. The deposit is lost.', rpc_unavailable: 'Solana did not answer. Try again in a moment.', api_unavailable: 'The service did not answer. Try again in a moment.',
  condition_not_met: 'The account is not in that state yet, so nothing was shown. Do the work, then come back here and show it before the window closes.', aborted: 'Stopped.', nothing_due: 'There is nothing to do right now.', not_open: 'This is not open yet. The programs are not on Solana so far, so nothing was sent.', posting_closed: 'New jobs are closed, so nothing was sent.', not_named_worker: 'This job is for another address.', unknown_kind: 'This site cannot build this kind of job yet. The command line tool can.',
}
export const errorText = (e: ActionError) => SAY[e.code] ?? e.text
const DOING: Record<string, string> = { preparing: 'Preparing', uploading: 'Uploading', awaiting_signature: 'Approve in your wallet', sending: 'Sending to Solana', confirming: 'Confirming', waiting: 'Waiting for the next slot', confirmed: 'Done' }
const CHANGED = 'Something changed, so these costs no longer apply. Read them again.'

export interface ActionProps<T, D> {
  /** What gets signed. It is read once, together with the costs, so the wallet is asked for exactly what the costs were read for. */
  take?: () => D
  /** A text that changes with the input. When it changes while the costs are open, they are dropped. */
  of?: string
  /** Costs to show before the wallet is asked. Without it the wallet is asked at once. */
  quote?: (d: D) => Promise<Quote>
  run: (s: WalletSession, o: ActionOptions, d: D) => Promise<ActionResult<T>>
  onFields?: (e: FieldError[]) => void
  /** `here` is false when the visitor has left the page meanwhile. */
  done?: (v: T, here: boolean) => void
  /** True from the click until the answer. For a place that would swap the button for something else halfway. */
  onBusy?: (busy: boolean) => void
  /** The message after it worked. */
  says?: string | ((v: T) => string); children: string; disabled?: boolean; tone?: 'main' | 'soft' | 'ink'; small?: boolean; icon?: ReactNode
}
export function ActionButton<T, D = undefined>({ take, of = '', quote, run, onFields, onBusy, done, says = 'Done.', children, disabled, tone = 'main', small, icon }: ActionProps<T, D>) {
  const { session } = useWallet(), now = `${session?.address ?? ''} ${of}`
  const [p, setP] = useState<ActionProgress | null>(null), [wrong, setWrong] = useState<{ text: string; of: string | null } | null>(null), [asking, setAsking] = useState(false)
  const [held, setHeld] = useState<{ q: Extract<Quote, { ok: true }>; d: D; of: string } | null>(null)
  // what went wrong is about the input as it was, so it goes away with the next change
  const last = useRef(now); last.current = now
  const setError = (text: string | null) => setWrong(text ? { text, of: last.current } : null), error = wrong && (wrong.of === null || wrong.of === now) ? wrong.text : null
  const live = useRef(true), going = useRef(false), box = useRef<HTMLDivElement>(null), late = useRef(false)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])

  // costs belong to the input they were read for
  const old = !!held && (held.of !== now || !!disabled), q = held && (p || !old) ? held.q : null
  useEffect(() => {
    if (!old) return
    if (p) { late.current = true; return }
    setHeld(null); if (!late.current) setWrong({ text: CHANGED, of: null }); late.current = false
  }, [old, p])
  // the pressed button is replaced by the next one, and the keyboard goes along
  const shown = useRef(false)
  useEffect(() => {
    if (shown.current === !!q) return
    shown.current = !!q
    if (q || document.activeElement === document.body) box.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }, [q])

  const send = async (d: D) => {
    if (!session) { openWallet(); return }
    if (going.current) return
    going.current = true
    const area = box.current?.closest<HTMLElement>('section, aside'); let signed = false
    onBusy?.(true); setError(null); setP({ phase: 'preparing', step: 1, steps: 1, stepId: '', signature: null })
    const bad = (text: string) => { if (live.current) setError(text); else toast(text, true) }
    try {
      const r = await run(session, { onProgress: (x) => { if (x.signature || x.phase === 'sending' || x.phase === 'confirming') signed = true; if (live.current) setP(x) } }, d)
      if (r.ok) { const said = typeof says === 'string' ? says : says(r.value); if (live.current) setHeld(null); toast(said, false, r.signatures.at(-1) ?? null); done?.(r.value, live.current) } else bad(errorText(r.error))
    } catch { bad(signed ? 'You signed, but this page lost track of what came after. Look at your account before you try again.' : 'Something went wrong on this page. Nothing was signed.') }
    going.current = false
    if (live.current) setP(null)
    onBusy?.(false)
    setTimeout(() => {
      if (document.activeElement !== document.body) return
      // the button may be gone, or the whole part of the page with it
      const next = box.current?.querySelector<HTMLElement>('button:not([disabled])'), to = next ?? (area?.isConnected ? area : document.querySelector<HTMLElement>('main'))
      if (!next && to) to.tabIndex = -1
      to?.focus({ preventScroll: true })
    }, 80)
  }
  const click = async () => {
    if (busy) return
    if (!session) { openWallet(); return }
    const d = take?.() as D
    if (!quote) return send(d)
    setAsking(true); setError(null)
    try { const r = await quote(d); if (!live.current) return; if (r.ok) { onFields?.([]); setHeld({ q: r, d, of: now }) } else { onFields?.(r.fieldErrors); setError(errorText(r.error)) } } catch { if (live.current) setError('The costs could not be read. Try again.') }
    if (live.current) setAsking(false)
  }
  const busy = !!p || asking, b = `btn btn-${tone}${small ? ' btn-s' : ''}`
  const face = busy ? <><span className="spin"><Icon icon={LoaderCircle} size={18} /></span>{p ? DOING[p.phase] ?? 'Working' : 'Reading the costs'}{p && p.steps > 1 && <small className="num">{p.step} of {p.steps}</small>}</> : null
  return <div className="act" ref={box}>
    <AnimatePresence initial={false}>{q && <motion.div className="costs" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}><div>{q.ruleText && <><h3>Paid when this is true</h3><p className="costs-rule">{q.ruleText}</p></>}<h3>You approve</h3>
      <dl>{q.lines.map((l) => <div key={l.id}><dt>{l.text}{BACK[l.returned] && <small>{BACK[l.returned]}</small>}</dt><dd><MoneyText m={l.amount} places={9} /></dd></div>)}<div className="costs-sum"><dt>Together</dt><dd>{q.totals.map((t) => <MoneyText key={t.mint.id} m={t} places={9} />)}</dd></div></dl>
      {q.warnings.map((w) => <p key={w.code} className="act-error">{w.text}</p>)}</div></motion.div>}</AnimatePresence>
    {q ? <div className="act-two"><button className={b} aria-disabled={busy} aria-busy={busy} onClick={() => { if (!busy && held && !old) void send(held.d) }}>{face ?? 'Sign in your wallet'}</button>{!busy && <button className="btn btn-soft" onClick={() => { setHeld(null); setError(null) }}>Back</button>}</div>
      : <button className={b} disabled={disabled && !busy} aria-disabled={busy} aria-busy={busy} onClick={() => void click()}>{face ?? <>{session ? <>{icon}{children}</> : `Connect to ${children.replace(/^./, (c) => c.toLowerCase())}`}</>}</button>}
    {error && <p className="act-error" role="alert">{error}</p>}
  </div>
}
const BACK: Record<string, string> = { on_close: 'Comes back when the account is closed', unless_lost: 'Comes back unless it is lost', if_unclaimed: 'Comes back if nobody passes' }
