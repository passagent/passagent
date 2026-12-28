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
