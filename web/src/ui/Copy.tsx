/** Copying text. The tick only shows when the text really is on the clipboard. */
import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide'
import { Icon } from './bits'
import { toast } from './toast'

/** For pages where the browser keeps the clipboard shut. The field has to stand next to the button, or an open dialog blocks it. */
function byHand(text: string) {
  const from = document.activeElement as HTMLElement | null, el = document.createElement('textarea'); let ok = false
  el.value = text; el.className = 'sr'; (from?.parentElement ?? document.body).append(el); el.select()
  try { ok = document.execCommand('copy') } catch { /* not allowed either */ }
  el.remove(); from?.focus(); return ok
}
export function useCopy(): [done: boolean, copy: (text: string) => Promise<void>] {
  const [done, setDone] = useState(false), t = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(t.current), [])
  return [done, async (text) => {
    try { await navigator.clipboard.writeText(text) } catch { if (!byHand(text)) { toast('The browser did not allow copying. Select the text and copy it yourself.', true); return } }
    setDone(true); clearTimeout(t.current); t.current = setTimeout(() => setDone(false), 1400)
  }]
}
export function CopyLine({ text, show }: { text: string; show: string }) {
  const [done, copy] = useCopy()
  return <button className="copy" onClick={() => void copy(text)} aria-label={`Copy ${text}`}>{show}<Icon icon={done ? Check : Copy} size={16} /></button>
}
export function CopyIcon({ text, label, disabled }: { text: string; label: string; disabled?: boolean }) {
  const [done, copy] = useCopy()
  return <button className="icon-btn" aria-label={label} disabled={disabled} onClick={() => void copy(text)}><Icon icon={done ? Check : Copy} /></button>
}
