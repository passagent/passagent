/** Draws a form from data. A field type it has never seen becomes a plain text input, so a new job type needs no change here. */
import { useId, type ReactNode } from 'react'
import { Paperclip, X } from 'lucide'
import type { FieldSpec } from '../adapter/types'
import { Icon } from './bits'
import { amountError } from '../lib/amount'
import { nameOf, readFile, sizeText } from '../lib/file'

/** An amount as somebody types it. What does not work is said below; the text is never changed under the fingers. */
export function AmountField({ label, value, put, decimals, unit, error, hint, children }: { label: string; value: string; put: (v: string) => void; decimals: number; unit: string; error?: string | null; hint?: string | undefined; children: ReactNode }) {
  const id = useId(), bad = amountError(value, decimals, unit) ?? error
  return <div className="field"><label className="field-l" htmlFor={id}>{label}</label>
    <div className="amount" data-bad={!!bad}><input id={id} className="num" inputMode="decimal" autoComplete="off" placeholder="0" maxLength={40} value={value} aria-invalid={!!bad} aria-describedby={bad || hint ? `${id}h` : undefined} onChange={(e) => put(e.target.value)} />{children}</div>
    {(bad || hint) && <small id={`${id}h`} data-bad={bad ? 'true' : undefined} role={bad ? 'status' : undefined}>{bad ?? hint}</small>}</div>
}

/** One file. Once picked, its name and size stay in view. */
export function FileField({ label, hint, value, put, max, accept, error, optional }: { label: string; hint?: ReactNode; value: Uint8Array | null; put: (v: Uint8Array | null) => void; max?: number | null; accept?: string; error?: string; optional?: boolean }) {
  const id = useId()
  return <div className="field"><label htmlFor={id} className="field-l">{label}{optional && <small>Optional</small>}</label>
    {value ? <div className="filed"><Icon icon={Paperclip} size={18} /><b>{nameOf(value)}</b><span className="num">{sizeText(value.length)}</span><button type="button" className="icon-btn" aria-label={`Remove ${nameOf(value)}`} onClick={() => { put(null); setTimeout(() => document.getElementById(id)?.focus({ preventScroll: true })) }}><Icon icon={X} size={18} /></button></div>
      : <input id={id} type="file" className="file" accept={accept} aria-describedby={`${id}h`} aria-invalid={!!error} onChange={async (e) => { const x = e.target.files?.[0], b = x && await readFile(x, max); if (b) put(b); else e.target.value = '' }} />}
    <small id={`${id}h`} data-bad={!!error}>{error ?? hint}</small></div>
}

export function Fields({ fields, values, put, errors = {} }: { fields: FieldSpec[]; values: Record<string, unknown>; put: (key: string, v: unknown) => void; errors?: Record<string, string> }) {
  return !fields.length ? null : <div className="fields">{fields.map((f) => <One key={f.key} f={f} v={values[f.key]} put={(v) => put(f.key, v)} error={errors[f.key]} />)}</div>
}
function One({ f, v, put, error }: { f: FieldSpec; v: unknown; put: (v: unknown) => void; error?: string }) {
  const id = useId(), text = v === undefined || v === null || v instanceof Uint8Array ? '' : String(v), same = { id, 'aria-describedby': `${id}h`, 'aria-invalid': !!error, spellCheck: false, value: text, placeholder: f.example ?? '' }
  if (f.type === 'file') return <FileField label={f.label} hint={f.help} value={v instanceof Uint8Array ? v : null} put={put} max={f.maxLen} error={error} optional={!f.required} />
  const long = f.type === 'textarea' || f.type === 'json'
  return <div className="field" data-half={['select', 'integer', 'decimal'].includes(f.type) || undefined}><label htmlFor={id} className="field-l">{f.label}{!f.required && <small>Optional</small>}</label>
    {f.type === 'select' ? <select id={id} value={text} onChange={(e) => put(e.target.value)}>{!f.required ? <option value="">Not set</option> : !f.options?.some((o) => o.value === text) && <option value={text}>Choose one</option>}{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
      : long ? <textarea {...same} className="mono" rows={3} maxLength={f.maxLen ?? undefined} onChange={(e) => put(e.target.value)} />
      : <input {...same} className="mono" inputMode={f.type === 'integer' ? 'numeric' : f.type === 'decimal' ? 'decimal' : undefined} maxLength={f.maxLen ?? undefined} onChange={(e) => put(e.target.value)} />}
    <small id={`${id}h`} data-bad={!!error}>{error ?? f.help}</small></div>
}
