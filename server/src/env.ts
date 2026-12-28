// Every setting of the server, read once. Names and meanings are listed in /.env.example.
import { isAddress } from 'escrow-sdk/bytes'
import type { Address } from 'escrow-sdk/types'

export type Cluster = 'mainnet-beta' | 'devnet' | 'localnet'
/** Nodes that anybody may ask, used when no address is set, and behind the ones that are. */
const PUBLIC: Record<Cluster, string[]> = { 'mainnet-beta': ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'], devnet: ['https://api.devnet.solana.com'], localnet: ['http://127.0.0.1:8899'] }
const root = (path: string) => new URL(`../../${path}`, import.meta.url).pathname
export interface Env {
  port: number; host: string; databaseUrl: string; dataDir: string; webDir: string; registryDir: string
  cluster: Cluster; rpc: string[]; launchRpc: string[]; indexEveryMs: number; refreshEveryMs: number
  tokenMint: string; xUrl: string; launchEveryMs: number
  defaultPool: Address | null; tokenPool: Address | null; tokenPoolMinRunners: number; pools: Address[]
  verifyPay: string; commitDeposit: string; fuelLimit: string; deadlineSecs: number; /** Per token, in whole units. The token is a symbol of the list, TOKEN for the project's own, or an address. */ maxRewards: { token: string; amount: string }[]
  siteUrl: string; repoUrl: string | null; sourceCommit: string | null; packages: { sdk: string; cli: string; mcp: string }; connect: string[]
  proxyHeader: string; rate: number; maxLooseBytes: number; drainMs: number; calmMs: number; hold: boolean
  problems: string[]
}
const USUAL_CAPS = 'SOL:1,USDC:100'
const readCaps = (v: string) => v.split(',').flatMap((x) => { const m = /^\s*(\w{1,44})\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(x); return m ? [{ token: m[1]!, amount: m[2]! }] : [] })
/** The limit of the beta when the setting names only tokens nobody knows yet. Without it there would be no limit at all. */
export const usualCaps = () => readCaps(USUAL_CAPS)
export function readEnv(e: Record<string, string | undefined> = process.env): Env {
  const s = (k: string) => (e[k] ?? '').trim(), problems: string[] = [], list = (k: string) => s(k).split(',').map((x) => x.trim()).filter(Boolean)
  const num = (k: string, or: number, lo: number, hi: number) => { if (!s(k)) return or; const n = Number(s(k)); if (Number.isFinite(n) && n >= lo && n <= hi) return n; problems.push(`${k} has to be a number from ${lo} to ${hi}`); return or }
  const whole = (k: string, or: string) => { if (!s(k)) return or; if (/^\d{1,19}$/.test(s(k))) return s(k); problems.push(`${k} has to be a whole number`); return or }
  const urls = (k: string, or: string[]) => { const l = list(k).filter((u) => /^https?:\/\/\S+$/.test(u) || (problems.push(`${k} holds something that is no address of a node`), false)); return l.length ? [...l, ...or.filter((x) => !l.includes(x)).slice(0, 1)] : or }
  const https = (k: string) => { if (!s(k)) return null; if (/^https:\/\/[^\s"'<>;]+$/.test(s(k))) return s(k); problems.push(`${k} has to start with https://`); return null }
  const address = (k: string) => { if (!s(k)) return null; if (isAddress(s(k))) return s(k); problems.push(`${k} is not a Solana address`); return null }
  const caps = () => {
    if (s('MAX_REWARDS').toLowerCase() === 'none') return []
    const l = readCaps(s('MAX_REWARDS')); if (l.length && l.length === list('MAX_REWARDS').length) return l
    if (s('MAX_REWARDS')) problems.push(`MAX_REWARDS is a list like ${USUAL_CAPS}, or none`); return readCaps(USUAL_CAPS)
  }
  const named = s('CLUSTER') || 'mainnet-beta', cluster = (named in PUBLIC ? named : (problems.push('CLUSTER is mainnet-beta, devnet or localnet'), 'mainnet-beta')) as Cluster
  // A node of one's own on localnet has no public one behind it.
  const rpc = urls('SOLANA_RPC_URL', cluster === 'localnet' && s('SOLANA_RPC_URL') ? [] : PUBLIC[cluster]), publicUrl = s('RAILWAY_PUBLIC_DOMAIN')
  return {
    port: num('PORT', 8787, 0, 65535), host: s('HOST') || '0.0.0.0', databaseUrl: s('DATABASE_URL'), dataDir: s('DATA_DIR') || root('.data/db'), webDir: s('WEB_DIR') || root('web/dist'), registryDir: s('REGISTRY_DIR') || root('registry'),
    cluster, rpc, launchRpc: urls('LAUNCH_RPC_URL', cluster === 'mainnet-beta' ? rpc : PUBLIC['mainnet-beta']), indexEveryMs: num('INDEX_EVERY_MS', 4000, 50, 600_000), refreshEveryMs: num('REFRESH_EVERY_MS', 300_000, 200, 86_400_000),
    tokenMint: s('TOKEN_MINT'), xUrl: s('X_URL'), launchEveryMs: num('LAUNCH_EVERY_MS', 10_000, 50, 600_000),
    defaultPool: address('DEFAULT_POOL'), tokenPool: address('TOKEN_POOL'), tokenPoolMinRunners: num('TOKEN_POOL_MIN_RUNNERS', 2, 1, 1000), pools: list('POOLS').filter((x) => isAddress(x) || (problems.push('POOLS holds something that is not a Solana address'), false)),
    verifyPay: whole('VERIFY_PAY', '2000000'), commitDeposit: whole('COMMIT_DEPOSIT', '2000000'), fuelLimit: whole('FUEL_LIMIT', '2000000000'), deadlineSecs: num('DEADLINE_SECS', 259_200, 600, 7_776_000),
    maxRewards: caps(),
    siteUrl: (/^https?:\/\/[^\s"<>]+$/.test(s('SITE_URL')) ? s('SITE_URL') : publicUrl ? `https://${publicUrl}` : '').replace(/\/+$/, ''), repoUrl: https('REPO_URL'), sourceCommit: /^[0-9a-f]{7,64}$/.test(s('SOURCE_COMMIT')) ? s('SOURCE_COMMIT') : null,
    packages: { sdk: s('PACKAGE_SDK'), cli: s('PACKAGE_CLI'), mcp: s('PACKAGE_MCP') }, connect: list('CSP_CONNECT').filter((x) => /^(https|wss):\/\/[\w.*:-]+$/.test(x) || (problems.push('CSP_CONNECT holds something that is not the address of a server'), false)),
    proxyHeader: s('TRUST_PROXY_HEADER').toLowerCase(), rate: num('RATE_LIMIT_FACTOR', 1, 0.1, 10_000), maxLooseBytes: num('MAX_LOOSE_MB', 512, 1, 100_000) * 1024 * 1024, drainMs: num('DRAIN_SECONDS', 5, 0, 120) * 1000, calmMs: num('CALM_SECONDS', 0, 0, 120) * 1000, hold: s('HOLD_READY') === '1', problems,
  }
}
