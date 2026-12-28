/**
 * Encoders: how the values of a form become what a job stores, and how that becomes a sentence again.
 * DESIGN.md sections 5, 9, 10 and 12. An encoder is registered under the id a job type names.
 */
import { base64, EMPTY_HASH, hashOf, hex, isAddress, le, text, unhex, unle, utf8 } from './bytes.ts'
import { packReplayCheck, packStateCheck, readStateCheck, STATE_MODES, STATE_OPS, type StateCondition } from './layout.ts'
import { REPLAY_VERIFIER, STATE_VERIFIER } from './programs.ts'
import type { Address, FieldError, FieldSpec, Hex32, TemplateInfo, U64 } from './types.ts'

export type Values = Record<string, unknown>
export interface EncodeContext {
  /** The fields of the job type. */
  fields: FieldSpec[]
  /** The template of the job type, null when it has none. */
  template?: TemplateInfo | null
  /** Encoder 'raw': the poster's own check program. */
  checkBytes?: Uint8Array | null
  /** Replay checks: without both of them `checkData` is null. */
  pool?: Address | null
  fuelLimit?: U64 | bigint | null
}
export interface Encoded {
  checkData: Uint8Array | null
  checkHash: Hex32
  /** Null: the job has no parameter blob. */
  paramsBytes: Uint8Array | null
  /** SHA-256 of the empty string when there are none. */
  paramsHash: Hex32
}
export interface Encoder {
  /** Throws `Invalid` when a value does not fit. */
  encode(values: Values, ctx: EncodeContext): Encoded
  /** The rule as a sentence, from the bytes on chain. Null when there is nothing to say. */
  describe(checkData: Uint8Array): string | null
  /** The form values behind the bytes on chain, as far as they can be read back. */
  decode(checkData: Uint8Array, paramsBytes: Uint8Array | null): Values | null
  /** What to pass to `judge` as the witness. Left out: nothing. */
  witness?(artifact: Uint8Array): Uint8Array
}
/** The form values cannot be used. One entry per field. */
export class Invalid extends Error {
  fieldErrors: FieldError[]
  constructor(fieldErrors: FieldError[]) { super(fieldErrors.map((e) => e.text).join('. ')); this.name = 'Invalid'; this.fieldErrors = fieldErrors }
}

const encoders = new Map<string, Encoder>()
export const registerEncoder = (id: string, encoder: Encoder): void => { encoders.set(id, encoder) }
/** Null for an id nobody registered: the adapter answers `unknown_kind`. */
export const encoderOf = (id: string): Encoder | null => encoders.get(id) ?? null

/* ---------- the fields of a form ---------- */

export const MAX_PARAMS = 262_144, MAX_CHECK = 1_048_576
const str = (v: unknown) => String(v ?? '')
const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (v instanceof Uint8Array && !v.length)
/** The fields that count for these values. */
export const inUse = (fields: FieldSpec[], values: Values): FieldSpec[] => fields.filter((f) => !f.when || f.when.in.includes(str(values[f.when.key])))
const say = (n: string) => BigInt(n).toLocaleString('en-US')
const bytesText = (n: number) => n >= 1024 ? `${Math.floor(n / 1024)} KB` : `${n} bytes`

function wrong(f: FieldSpec, v: unknown): [code: string, text: string] | null {
  if (isEmpty(v)) return f.required ? ['missing', `${f.label} is missing`] : null
  if (f.type === 'file') return !(v instanceof Uint8Array) ? ['invalid', 'Choose a file'] : v.length > (f.maxLen ?? MAX_PARAMS) ? ['too_long', `The file is larger than ${bytesText(f.maxLen ?? MAX_PARAMS)}`] : null
  if (typeof v !== 'string') return ['invalid', 'This has to be text']
  const t = v.trim(), decimal = f.type === 'decimal'
  if (f.maxLen !== null && [...v].length > f.maxLen) return ['too_long', `${f.maxLen.toLocaleString('en-US')} characters at most`]
  if (!v.isWellFormed()) return ['invalid', 'This text has a broken character in it']
  if (f.type === 'address') return isAddress(t) ? null : ['invalid', 'This is not a Solana address']
  if (f.type === 'hex') return /^(0x)?([0-9a-f]{2})+$/i.test(t) ? null : ['invalid', 'Use 0 to 9 and a to f, two characters for each byte']
  if (f.type === 'json') { try { JSON.parse(t); return null } catch { return ['invalid', 'This is not valid JSON'] } }
  if (f.type === 'select') return f.options?.some((o) => o.value === t) ? null : ['invalid', 'Choose one of the options']
  if (f.type !== 'integer' && !decimal) return null
  if (!(decimal ? /^-?(\d+\.?\d*|\.\d+)$/ : /^-?\d+$/).test(t)) return ['invalid', decimal ? 'Use digits and a dot, like 12.5' : 'Use a whole number']
  const below = (a: string, b: string) => decimal ? Number(a) < Number(b) : BigInt(a) < BigInt(b), low = f.min !== null && below(t, f.min), high = f.max !== null && below(f.max, t), show = (x: string) => decimal ? x : say(x)
  return !low && !high ? null : ['out_of_range', f.min !== null && f.max !== null ? `Between ${show(f.min)} and ${show(f.max)}` : low ? `${show(f.min!)} or more` : `${show(f.max!)} or less`]
}

/** What is wrong with the values of a form, field by field. The rules of a template count too. */
export function fieldErrors(fields: FieldSpec[], values: Values, template?: TemplateInfo | null): FieldError[] {
  const errors: FieldError[] = []
  for (const f of inUse(fields, values)) { const x = wrong(f, values[f.key]); if (x) errors.push({ key: f.key, code: x[0], text: x[1] }) }
  if (template) for (const [key, text] of Object.entries(RULES[template.id]?.(values) ?? {})) if (!errors.some((e) => e.key === key)) errors.push({ key, code: 'invalid', text })
  return errors
}

/** The rows `formula.fit` compares with, or the sentence that says what to change. The check itself refuses the same rows, but only once the money is locked. */
export function formulaRows(v: unknown): [input: bigint, output: bigint][] | string {
  const raw = str(v).split(/\s+/).filter(Boolean), rows: [input: bigint, output: bigint][] = [], seen = new Set<bigint>(), cut = (x: string) => x.length > 24 ? `${[...x].slice(0, 23).join('')}…` : x
  for (const x of raw) {
    const m = /^(-?\d+)=(-?\d+)$/.exec(x); if (!m) return `Write each row as input=output in whole numbers, like 3=6. This one is not: ${cut(x)}`
    const [n, out] = [m[1]!, m[2]!].map((d) => (/^-?\d{1,19}$/.test(d) && BigInt.asIntN(64, BigInt(d)) === BigInt(d) ? BigInt(d) : null)) as [bigint | null, bigint | null]
    if (n === null || out === null) return `This row has a number that is too large: ${cut(x)}`
    if (seen.has(n)) return `The input ${n} is there twice`
    seen.add(n); rows.push([n, out])
  }
  if (rows.length < 4) return `At least 4 rows are needed. There ${rows.length === 1 ? 'is' : 'are'} ${rows.length}`
  if (rows.length > 64) return `64 rows at most. There are ${rows.length}`
  return new Set(rows.map((r) => r[1])).size < 2 ? 'Every row has the same output. Add one with another' : rows
}
const isModule = (v: unknown) => v instanceof Uint8Array && hex(v.subarray(0, 8)) === '0061736d01000000'
const whole = (v: unknown) => /^-?\d+$/.test(str(v).trim()) ? BigInt(str(v).trim()) : null
/** What a template asks of its settings beyond their type: with other settings no work could pass. */
const RULES: Record<string, (v: Values) => Record<string, string>> = {
  'formula.fit': (v): Record<string, string> => { const r = formulaRows(v.rows); return typeof r === 'string' ? { rows: r } : {} },
  'json.schema': (v): Record<string, string> => str(v.fields).trim().split(/\s+/).every((f) => /^.+:(text|number|integer|date|boolean)$/.test(f)) ? {} : { fields: 'Every field needs a type, like total:number' },
  'code.match-reference': (v) => ({
    ...(isModule(v.reference) ? {} : { reference: 'This is not a WebAssembly module' }), ...(isEmpty(v.generator) || isModule(v.generator) ? {} : { generator: 'This is not a WebAssembly module' }),
    ...(((min, max) => min !== null && max !== null && min > max)(whole(v.inputMin), whole(v.inputMax)) ? { inputMax: 'This is less than the shortest input' } : {}),
  }),
}

/** The parameters of a template job: the values in use as one JSON object, keys in ascending order, no white space. */
export function paramsOf(fields: FieldSpec[], values: Values): Uint8Array {
  const out: Values = {}
  for (const f of inUse(fields, values).toSorted((a, b) => (a.key < b.key ? -1 : 1))) {
    const v = values[f.key]; if (isEmpty(v)) continue
    const t = str(v).trim()
    out[f.key] = v instanceof Uint8Array ? base64(v) : f.type === 'json' ? JSON.parse(t) as unknown : f.type === 'integer' ? BigInt(t).toString() : f.type === 'text' || f.type === 'textarea' ? v : t
  }
  return utf8(JSON.stringify(out))
}
/** Parameters as they are stored, back to an object. Null when the bytes are no JSON object. */
export function readParams(bytes: Uint8Array): Values | null {
  try { const v = JSON.parse(text(bytes) ?? '') as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Values : null } catch { return null }
}

/** "Rows add up to {total}" with the values put in. One pass, so a brace inside a value stays a brace. */
export const fillRule = (t: Pick<TemplateInfo, 'rule' | 'fields'>, values: Values): string => t.rule.replace(/\{(\w+)\}/g, (all, key: string) => {
  const f = t.fields.find((x) => x.key === key), v = values[key]
  return !f ? all : isEmpty(v) || f.type === 'file' ? '…' : typeof v === 'object' ? JSON.stringify(v) : str(v)
})

/* ---------- replay checks ---------- */

const replayData = (c: EncodeContext) => c.pool && c.fuelLimit !== null && c.fuelLimit !== undefined ? packReplayCheck({ pool: c.pool, fuelLimit: BigInt(c.fuelLimit) }) : null
const refuse = (errors: FieldError[]) => { if (errors.length) throw new Invalid(errors) }

registerEncoder('json-canonical-v1', {
  encode(values, ctx) {
    refuse(fieldErrors(ctx.fields, values, ctx.template))
    if (!ctx.template) throw new TypeError('this encoder needs the template of the job type')
    const paramsBytes = paramsOf(ctx.fields, values)
    if (paramsBytes.length > MAX_PARAMS) {
      const size = (f: FieldSpec) => { const v = values[f.key]; return v instanceof Uint8Array ? v.length * 4 / 3 : str(v).length }, most = ctx.fields.reduce((a, b) => (size(b) > size(a) ? b : a))
      refuse([{ key: most.key, code: 'too_long', text: `All fields together take more than ${bytesText(MAX_PARAMS)}` }])
    }
    return { checkData: replayData(ctx), checkHash: ctx.template.checkHash, paramsBytes, paramsHash: hashOf(paramsBytes) }
  },
  describe: () => null,
  decode: (_, params) => params && readParams(params),
})

registerEncoder('raw', {
  encode(values, ctx) {
    refuse(fieldErrors(ctx.fields, values))
    const check = ctx.checkBytes, params = values.params instanceof Uint8Array && values.params.length ? values.params : null
    refuse(!check?.length ? [{ key: 'checkBytes', code: 'missing', text: 'The check program is missing' }] : !isModule(check) ? [{ key: 'checkBytes', code: 'invalid', text: 'This is not a WebAssembly module' }] : check.length > MAX_CHECK ? [{ key: 'checkBytes', code: 'too_long', text: `The check program is larger than ${bytesText(MAX_CHECK)}` }] : [])
    return { checkData: replayData(ctx), checkHash: hashOf(check!), paramsBytes: params, paramsHash: params ? hashOf(params) : EMPTY_HASH }
  },
  describe: () => null,
  decode: (_, params) => (params?.length ? { params } : {}),
})

/* ---------- state checks ---------- */

const ANY = '11111111111111111111111111111111'
/** What is wrong with the value of a condition, or null. */
function valueError(v: Values, len: number): string | null {
  const t = str(v.value).trim(), order = v.op === 'ge' || v.op === 'le'
  if (order && len > 16) return 'At least and at most work up to 16 bytes'
  if (/^0x/i.test(t)) return order ? 'At least and at most need a number' : t.length === 2 + 2 * len && /^0x[0-9a-f]*$/i.test(t) ? null : `Exact bytes need ${2 * len} characters after 0x`
  if (!/^\d+$/.test(t)) return 'Use a whole number, or 0x and the exact bytes'
  return BigInt(t) < 1n << BigInt(8 * len) ? null : `This does not fit into ${len} ${len === 1 ? 'byte' : 'bytes'}`
}
/** The condition a form describes. Throws `Invalid`. */
export function conditionOf(values: Values, fields: FieldSpec[]): StateCondition {
  refuse(fieldErrors(fields, values))
  const mode = STATE_MODES.indexOf(str(values.mode).trim() as (typeof STATE_MODES)[number]), target = str(values.target).trim()
  if (mode < 0) refuse([{ key: 'mode', code: 'invalid', text: 'Choose one of the options' }])
  if (mode === 2) return { target, owner: null, mode, offset: 0, len: 8, op: 0, value: '00'.repeat(8) }
  const data = mode === 0, op = STATE_OPS.indexOf(str(values.op).trim() as (typeof STATE_OPS)[number]), len = data ? Number(str(values.len).trim() || 8) : 8, offset = data ? Number(str(values.offset).trim() || 0) : 0
  if (op < 0) refuse([{ key: 'op', code: 'invalid', text: 'Choose one of the options' }])
  if (offset > 0xffffffff || offset < 0) refuse([{ key: 'offset', code: 'out_of_range', text: 'No account is that large' }])
  const bad = valueError(values, len); if (bad) refuse([{ key: len > 16 && op > 1 ? 'len' : 'value', code: 'invalid', text: bad }])
  const t = str(values.value).trim(), owner = str(values.owner).trim()
  return { target, owner: owner && owner !== ANY ? owner : null, mode, offset, len, op, value: /^0x/i.test(t) ? t.slice(2).toLowerCase() : hex(le(BigInt(t), len)) }
}

export const cutAddress = (a: Address): string => `${a.slice(0, 4)}…${a.slice(-4)}`
/** Base units as whole ones, without trailing zeros. */
export const units = (amount: bigint, decimals: number) => { const one = 10n ** BigInt(decimals), part = decimals ? (amount % one).toString().padStart(decimals, '0').replace(/0+$/, '') : ''; return `${(amount / one).toLocaleString('en-US')}${part && `.${part}`}` }
/** The other way. Null when it is no amount, or finer than the token goes. */
export function baseUnits(v: string, decimals: number): bigint | null { const m = /^(\d*)(?:\.(\d+))?$/.exec(v.trim()); return !m || !(m[1] || m[2]) || (m[2]?.length ?? 0) > decimals ? null : BigInt((m[1] ?? '') + (m[2] ?? '').padEnd(decimals, '0') || '0') }
const sol = (lamports: bigint) => units(lamports, 9)
/** The sentence for a condition. */
export function describeCondition(c: StateCondition): string {
  const who = cutAddress(c.target), owner = c.owner ? `, owned by ${cutAddress(c.owner)}` : '', op = STATE_OPS[c.op]!, bytes = unhex(c.value)
  if (c.mode === 2) return `${who} is closed`
  if (c.mode === 1) return `${who} holds ${{ ge: 'at least', le: 'at most', eq: 'exactly', ne: 'anything but' }[op]} ${sol(unle(bytes))} SOL${owner}`
  const one = c.len === 1, is = one ? { ge: 'is at least', le: 'is at most', eq: 'equals', ne: 'does not equal' } : { ge: 'are at least', le: 'are at most', eq: 'equal', ne: 'do not equal' }
  return `${one ? `Byte ${c.offset}` : `Bytes ${c.offset} to ${c.offset + c.len - 1}`} of ${who} ${is[op]} ${c.len <= 8 ? unle(bytes) : `0x${c.value}`}${owner}`
}
/** A stored condition, or null when no encoder of this package would have written it. */
function stateOf(checkData: Uint8Array): StateCondition | null {
  const c = readStateCheck(checkData)
  return c && STATE_MODES[c.mode] && STATE_OPS[c.op] && c.len >= 1 && c.len <= 32 && c.value.length === 2 * c.len ? c : null
}

registerEncoder('state-v1', {
  encode(values, ctx) {
    const checkData = packStateCheck(conditionOf(values, ctx.fields))
    return { checkData, checkHash: hashOf(checkData), paramsBytes: null, paramsHash: EMPTY_HASH }
  },
  describe(checkData) { const c = stateOf(checkData); return c && describeCondition(c) },
  decode(checkData) {
    const c = stateOf(checkData); if (!c) return null
    const mode = STATE_MODES[c.mode]!; if (mode === 'closed') return { target: c.target, mode }
    return { target: c.target, mode, op: STATE_OPS[c.op], value: c.len <= 8 || c.op > 1 ? unle(unhex(c.value)).toString() : `0x${c.value}`, ...(c.owner && { owner: c.owner }), ...(mode === 'data' && { offset: String(c.offset), len: String(c.len) }) }
  },
})

/* ---------- the rule of a job ---------- */

/** `JobCheck.ruleText`: the template's rule with the parameters in it, or the sentence for a condition. Null when neither is known. */
export function ruleText(x: { job: { verifier: Address; checkData: Uint8Array }; template: Pick<TemplateInfo, 'rule' | 'fields'> | null; params: Values | null }): string | null {
  if (x.job.verifier === STATE_VERIFIER) return encoderOf('state-v1')!.describe(x.job.checkData)
  return x.job.verifier === REPLAY_VERIFIER && x.template && x.params ? fillRule(x.template, x.params) : null
}
