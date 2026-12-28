/** Short messages at the bottom of the window. `<Toasts />` stands once, in main.tsx. */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUpRight, Check, X } from 'lucide'
import { explorer } from '../lib/explorer'
import { Icon } from './bits'

interface Toast { id: number; text: string; bad: boolean; tx: string | null }
let toasts: Toast[] = [], n = 0
const subs = new Set<() => void>(), set = (t: Toast[]) => { toasts = t; subs.forEach((f) => f()) }
export function toast(text: string, bad = false, tx: string | null = null) { const id = ++n; set([...toasts.slice(-2), { id, text, bad, tx }]); setTimeout(() => set(toasts.filter((t) => t.id !== id)), 5200) }

export function Toasts() {
  const list = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => toasts), box = useRef<HTMLDivElement>(null)
  // opened again for every message, so it also stands above the wallet sheet
  useEffect(() => { const b = box.current; if (!b?.showPopover || !list.length) return; if (b.matches(':popover-open')) b.hidePopover(); b.showPopover() }, [list])
  return <div className="toasts" role="status" popover="manual" ref={box}><AnimatePresence>{list.map((t) => <motion.div layout key={t.id} data-bad={t.bad} initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.97 }} transition={{ duration: 0.22 }}><Icon icon={t.bad ? X : Check} size={18} />{t.text}{t.tx && <a href={explorer('tx', t.tx)} target="_blank" rel="noreferrer">Transaction<Icon icon={ArrowUpRight} size={15} /></a>}</motion.div>)}</AnimatePresence></div>
}
