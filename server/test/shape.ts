/** Says whether a value has the shape of a type in docs/INTERFACE.md. Reads the few forms of TypeScript that the block there uses. */
import { readFileSync } from 'node:fs'

type T = { k: 'name'; name: string; args: T[] } | { k: 'list'; of: T } | { k: 'any'; of: T[] } | { k: 'is'; value: unknown } | { k: 'object'; fields: [name: string, optional: boolean, type: T][] }
const source = /```ts\n(\/\* -+ primitives[\s\S]*?)```/.exec(readFileSync(new URL('../../docs/INTERFACE.md', import.meta.url), 'utf8'))![1]!.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
const words = source.match(/'[^']*'|[A-Za-z_]\w*|\d+|=>|[^\s]/g)!
let at = 0
const peek = () => words[at], next = () => words[at++]!, eat = (w: string) => (words[at] === w ? (at++, true) : false), need = (w: string) => { const x = next(); if (x !== w) throw new Error(`expected ${w}, found ${x} near ${words.slice(at - 8, at + 3).join(' ')}`) }
function type(): T { eat('|'); const of = [unit()]; while (eat('|')) of.push(unit()); return of.length === 1 ? of[0]! : { k: 'any', of } }
function unit(): T {
  let t: T; const w = next()
  if (w === '{') { t = object() } else if (w === '(') { t = type(); need(')') } else if (w[0] === "'") t = { k: 'is', value: w.slice(1, -1) }
  else if (w === 'null' || w === 'true' || w === 'false') t = { k: 'is', value: JSON.parse(w) }
  else { const args: T[] = []; if (eat('<')) { do args.push(type()); while (eat(',')); need('>') } t = { k: 'name', name: w, args } }
  while (peek() === '[' && words[at + 1] === ']') { at += 2; t = { k: 'list', of: t } }
  return t
}
function object(): T { const fields: [string, boolean, T][] = []; while (!eat('}')) { const name = next(), optional = eat('?'); need(':'); fields.push([name, optional, type()]); while (eat(';') || eat(',')); } return { k: 'object', fields } }
const names = new Map<string, { params: string[]; base: T | null; is: T }>()
while (at < words.length) {
  need('export'); const kind = next(), name = next(), params: string[] = []; if (eat('<')) { do params.push(next()); while (eat(',')); need('>') }
  // The adapter has methods, which no answer of a server has.
  if (name === 'Adapter') break
  if (kind === 'type') { need('='); if (name === 'ActionResult' || name === 'Quote') { type(); eat(';'); continue } names.set(name, { params, base: null, is: type() }); eat(';'); continue }
  const base = eat('extends') ? type() : null; need('{')
  // Options with functions in them are not data either.
  if (/Options$/.test(name)) { for (let deep = 1; deep; ) { const w = next(); if (w === '{') deep++; else if (w === '}') deep-- } continue }
  names.set(name, { params, base, is: object() })
}
const PLAIN: Record<string, (v: unknown) => boolean> = { string: (v) => typeof v === 'string', number: (v) => typeof v === 'number' && Number.isFinite(v), boolean: (v) => typeof v === 'boolean', unknown: () => true }
/** What a name means beyond being text or a number. */
const FORM: Record<string, RegExp> = { Hex32: /^([0-9a-f]{64})?$/, Amount: /^\d+$/, U64: /^\d+$/, Address: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ }
type Scope = Map<string, { t: T; scope: Scope }>
function wrong(t: T, v: unknown, path: string, scope: Scope): string[] {
  if (t.k === 'is') return v === t.value ? [] : [`${path} is not ${JSON.stringify(t.value)}`]
  if (t.k === 'list') return Array.isArray(v) ? v.flatMap((x, i) => wrong(t.of, x, `${path}[${i}]`, scope)) : [`${path} is no list`]
  if (t.k === 'any') { const all = t.of.map((x) => wrong(x, v, path, scope)); return all.some((l) => !l.length) ? [] : all.sort((a, b) => b.join().length - a.join().length)[0]! }
  if (t.k === 'object') return fields(t.fields, v, path, scope, true)
  const given = scope.get(t.name); if (given) return wrong(given.t, v, path, given.scope)
  if (PLAIN[t.name]) return PLAIN[t.name]!(v) ? [] : [`${path} is no ${t.name}: ${JSON.stringify(v)}`]
  if (t.name === 'Record') return typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.entries(v).flatMap(([k, x]) => wrong(t.args[1]!, x, `${path}.${k}`, scope)) : [`${path} is no record`]
  const d = names.get(t.name); if (!d) throw new Error(`unknown type ${t.name}`)
  if (FORM[t.name] && !(typeof v === 'string' && FORM[t.name]!.test(v))) return [`${path} is no ${t.name}: ${JSON.stringify(v)}`]
  const inner: Scope = new Map(d.params.map((p, i) => [p, { t: t.args[i]!, scope }]))
  if (d.is.k !== 'object') return wrong(d.is, v, path, inner)
  return fields([...above(d.base), ...d.is.fields], v, path, d.base?.k === 'name' ? new Map([...inner, ...(names.get(d.base.name)?.params ?? []).map((p, i) => [p, { t: (d.base as any).args[i] as T, scope: inner }] as const)]) : inner, true)
}
const above = (t: T | null): [string, boolean, T][] => { if (t?.k !== 'name') return []; const d = names.get(t.name)!; return [...above(d.base), ...(d.is.k === 'object' ? d.is.fields : [])] }
function fields(list: [string, boolean, T][], v: unknown, path: string, scope: Scope, closed: boolean): string[] {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return [`${path} is no object: ${JSON.stringify(v)}`]
  const o = v as Record<string, unknown>
  return [...list.flatMap(([k, optional, t]) => (k in o && o[k] !== undefined ? wrong(t, o[k], `${path}.${k}`, scope) : optional ? [] : [`${path}.${k} is missing`])), ...(closed ? Object.keys(o).filter((k) => !list.some((f) => f[0] === k)).map((k) => `${path}.${k} is not in the interface`) : [])]
}
/** `name` as it is written in the interface, for example `Page<Worker>` or `PoolInfo[]`. Returns what is wrong, one line each. */
export function misfit(name: string, value: unknown): string[] { const m = /^(\w+)(?:<(\w+)>)?(\[\])?$/.exec(name)!, t: T = { k: 'name', name: m[1]!, args: m[2] ? [{ k: 'name', name: m[2], args: [] }] : [] }; return wrong(m[3] ? { k: 'list', of: t } : t, value, name, new Map()) }
