/** Amounts travel as decimal strings of base units. They are only turned into readable text here, without floats. */
export function fromBase(amount: string, decimals: number, places = 6): string {
  const s = amount.padStart(decimals + 1, '0'), whole = BigInt(s.slice(0, s.length - decimals) || '0').toLocaleString('en-US')
  const part = (decimals ? s.slice(-decimals) : '').slice(0, places).replace(/0+$/, '')
  return part ? `${whole}.${part}` : /[1-9]/.test(amount) && whole === '0' ? `<0.${'0'.repeat(places - 1)}1` : whole
}
/** The largest amount a token account can hold. */
const MOST = 18446744073709551615n
/** "12.5" with 6 decimals becomes "12500000". Null when `amountError` has something to say, or the text is empty. */
export function toBase(text: string, decimals: number): string | null {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(text.trim())
  if (!m || (!m[1] && !m[2]) || (m[2]?.length ?? 0) > decimals) return null
  const v = BigInt((m[1] || '0') + (m[2] ?? '').padEnd(decimals, '0'))
  return v > MOST ? null : v.toString()
}
/** What is wrong with an amount somebody typed, as a sentence. The text itself is never changed. */
export function amountError(text: string, decimals: number, unit: string): string | null {
  const t = text.trim()
  if (!t || toBase(t, decimals) !== null) return null
  if (!/^\d*\.?\d*$/.test(t) || t === '.') return t.includes(',') ? 'Use a dot for decimals and no commas, like 1250.5' : 'Use digits and a dot, like 12.5'
  return (t.split('.')[1]?.length ?? 0) > decimals ? `${unit} has ${decimals} decimal places at most` : 'That is more than a token account can hold'
}
