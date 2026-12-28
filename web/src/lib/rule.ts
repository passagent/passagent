import type { FieldSpec, TemplateInfo } from '../adapter/types'
import { nameOf } from './file'

/** "Rows add up to {total}" with the values put in. One pass, so a brace inside a value stays a brace. */
export const fillRule = (t: Pick<TemplateInfo, 'rule' | 'fields'>, values: Record<string, unknown>) => t.rule.replace(/\{(\w+)\}/g, (all, k: string) => (t.fields.some((f) => f.key === k) ? (values[k] === undefined || values[k] === null || values[k] === '' ? '…' : values[k] instanceof Uint8Array ? nameOf(values[k]) : String(values[k])) : all))
/** The fields that count for these values. A field with a `when` counts only while the other field has one of the values it names. */
export const inUse = (fields: FieldSpec[], values: Record<string, unknown>) => fields.filter((f) => !f.when || f.when.in.includes(String(values[f.when.key] ?? '')))
/** Values a form starts with. An optional field starts empty, and its example shows as a hint. */
export const exampleOf = (fields: FieldSpec[]) => Object.fromEntries(fields.map((f) => [f.key, f.required ? f.example ?? '' : '']))

export const isAddress = (v: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)
export const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim())
/** What is wrong with the values of a form, by field key. It keeps nonsense away from a check; the adapter still has the last word. */
export function problems(fields: FieldSpec[], values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of inUse(fields, values)) { const x = wrong(f, values[f.key]); if (x) out[f.key] = x }
  return out
}
function wrong(f: FieldSpec, v: unknown): string | null {
  if (isEmpty(v)) return f.required ? `${f.label} is missing` : null
  if (v instanceof Uint8Array) return null
  const t = String(v).trim()
  if (f.type === 'address') return isAddress(t) ? null : 'This is not a Solana address'
  if (f.type === 'hex') return /^(0x)?([0-9a-f]{2})+$/i.test(t) ? null : 'Use 0 to 9 and a to f, two characters for each byte'
  if (f.type === 'json') { try { JSON.parse(t); return null } catch { return 'This is not valid JSON' } }
  if (f.type !== 'integer' && f.type !== 'decimal') return null
  if (!(f.type === 'integer' ? /^-?\d+$/ : /^-?(\d+\.?\d*|\.\d+)$/).test(t)) return f.type === 'integer' ? 'Use a whole number' : 'Use digits and a dot, like 12.5'
  const n = Number(t), low = f.min !== null && n < Number(f.min), high = f.max !== null && n > Number(f.max), say = (x: string) => Number(x).toLocaleString('en-US')
  return !low && !high ? null : f.min !== null && f.max !== null ? `Between ${say(f.min)} and ${say(f.max)}` : low ? `${say(f.min!)} or more` : `${say(f.max!)} or less`
}
