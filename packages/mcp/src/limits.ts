/** The spending limits. The operator sets them, the server keeps them, and the model can neither see past them nor change them. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Limits { deposit: bigint; post: bigint; daily: bigint }
export class OverLimit extends Error {}
export function readLimits(env: NodeJS.ProcessEnv): Limits {
  const n = (k: string, or: bigint) => { const v = env[k]?.trim(); if (!v) return or; if (!/^\d{1,19}$/.test(v)) throw new Error(`${k} is a whole number of lamports`); return BigInt(v) }
  return { deposit: n('MAX_DEPOSIT_LAMPORTS', 5_000_000n), post: n('MAX_POST_LAMPORTS', 0n), daily: n('MAX_DAILY_LAMPORTS', 50_000_000n) }
}
const today = () => new Date().toISOString().slice(0, 10)
/** What went out today, on disk, so that a restart does not start the day again. Reserved before anything is signed. */
export class Purse {
  limits: Limits; file: string; private day = ''; private spent = 0n
  constructor(limits: Limits, file: string) { this.limits = limits; this.file = file; try { const j = JSON.parse(readFileSync(file, 'utf8')) as { day: string; spent: string }; this.day = j.day; this.spent = BigInt(j.spent) } catch { /* the first day */ } }
  private keep() { mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 }); writeFileSync(`${this.file}.new`, JSON.stringify({ day: this.day, spent: this.spent.toString() }), { mode: 0o600 }); renameSync(`${this.file}.new`, this.file) }
  get left(): bigint { const s = this.day === today() ? this.spent : 0n; return this.limits.daily > s ? this.limits.daily - s : 0n }
  /** Takes the amount out of the day, or says why not. The function it gives back returns what was not used after all. */
  take(kind: 'deposit' | 'post' | 'step', lamports: bigint): (unused?: bigint) => void {
    const most = kind === 'deposit' ? this.limits.deposit : kind === 'post' ? this.limits.post : null, name = kind === 'deposit' ? 'MAX_DEPOSIT_LAMPORTS' : 'MAX_POST_LAMPORTS'
    if (most !== null && lamports > most) throw new OverLimit(kind === 'post' && most === 0n ? 'Posting jobs is switched off here. The person who runs this server can allow it with MAX_POST_LAMPORTS.' : `This takes ${lamports} lamports, and the limit for one is ${most} (${name}). Only the person who runs this server can change it.`)
    if (lamports > this.left) throw new OverLimit(`This takes ${lamports} lamports, and ${this.left} are left for today (MAX_DAILY_LAMPORTS). Only the person who runs this server can change it.`)
    const day = today(); if (this.day !== day) { this.day = day; this.spent = 0n }
    this.spent += lamports; this.keep(); let open = true
    return (unused = 0n) => { if (!open) return; open = false; if (unused > 0n && this.day === day) { this.spent -= unused < lamports ? unused : lamports; this.keep() } }
  }
}
