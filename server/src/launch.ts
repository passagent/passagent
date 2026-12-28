// The launch of the project's own token. TOKEN_MINT is set before the token exists. Until it does, nothing this server says, writes or logs holds
// that address. Every ten seconds it asks Solana mainnet whether the mint is there. The first time it is, the address becomes public and the asking
// stops. The X account, X_URL, is public from the start. Nothing is stored: a server that starts later finds the mint with its first question, and /api/health waits for that answer.
import { isAddress } from 'escrow-sdk/bytes'
import { TOKEN, TOKEN_2022 } from 'escrow-sdk/programs'
import type { Rpc } from 'escrow-sdk/rpc'
import type { Address } from 'escrow-sdk/types'

export interface Launched { launched: boolean; tokenMint: Address | null; xUrl: string | null }
/** An X name has at most 15 letters, so a longer stand-in can never be somebody's account, and is never shown. */
export const xLink = (s: string) => { const m = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/.exec(s.trim()); return m ? `https://x.com/${m[1]}` : null }

export function launch({ mint, xUrl, rpc, every = 10_000, log = () => {} }: { mint: string; xUrl: string; rpc: Rpc; every?: number; log?: (s: string) => void }) {
  const valid = isAddress(mint), x = xLink(xUrl), heard = new Set<(l: Launched) => void>(), s = { launched: false, asked: false, checks: 0, at: null as string | null, error: null as string | null }
  let timer: ReturnType<typeof setTimeout> | null = null, on = false
  const view = (): Launched => (s.launched ? { launched: true, tokenMint: mint, xUrl: x } : { launched: false, tokenMint: null, xUrl: x })
  async function look() {
    timer = null
    const began = Date.now()
    try {
      const a = (await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]))?.value
      s.checks++; s.asked = true; s.at = new Date().toISOString()
      if (s.error) { s.error = null; log('launch: Solana answers again') }
      if (a && (a.owner === TOKEN || a.owner === TOKEN_2022) && a.data?.parsed?.type === 'mint') { s.launched = true; on = false; log('launch: the mint is on chain. Its address is public now'); heard.forEach((f) => f(view())); return }
    // What a node says can hold the address it was asked for, so only the kind of trouble is logged.
    } catch { if (!s.error) log('launch: Solana does not answer (still watching)'); s.error = 'no answer' }
    if (on) timer = setTimeout(look, Math.max(0, every - (Date.now() - began)))
  }
  return {
    start() {
      if (xUrl && !x) log('launch: X_URL is not the address of an X account, so none will be shown')
      if (!mint) { log('launch: TOKEN_MINT is empty, nothing to watch'); return }
      if (!valid) { log('launch: TOKEN_MINT is not a Solana address, nothing to watch'); return }
      on = true; log(`launch: watching for the mint every ${every / 1000} s. TOKEN_MINT stays hidden until it is there`)
      return look()
    },
    stop() { on = false; if (timer) clearTimeout(timer) },
    onLaunch(f: (l: Launched) => void) { heard.add(f) },
    /** True once this server knows whether the token is out, so a new deploy never takes over with a page that hides a launched one. */
    known: () => !valid || s.asked,
    view,
    /** For the operator. Says that values are set, never what they are. */
    status: () => ({ launched: s.launched, watching: on, everySeconds: every / 1000, checks: s.checks, checkedAt: s.at, error: s.error, mintSet: valid, xSet: xUrl !== '', xUsable: x !== null }),
  }
}
export type Launch = ReturnType<typeof launch>
