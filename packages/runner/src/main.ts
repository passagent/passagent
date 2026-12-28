/** Runs until it is stopped. Settings: API_BASE, SOLANA_RPC_URL or RPC_URL, RUNNER_KEYPAIR or KEYPAIR (a path or the key itself), POOL, MIN_VERIFY_PAY, EVERY_MS, JANITOR=0. */
import { clientOf, signerFrom } from 'escrow-sdk/node'
import { Runner } from './runner.ts'

const log = (text: string) => console.log(`${new Date().toISOString().slice(0, 19)}Z ${text}`)
try {
  const e = process.env
  // it lists the accounts of the programs, which the site's own address for questions does not do
  if (!e.SOLANA_RPC_URL && !e.RPC_URL) throw new Error('set SOLANA_RPC_URL to a Solana node')
  const signer = await signerFrom(e), client = clientOf(e, { patienceMs: 60_000 }), least = e.MIN_VERIFY_PAY?.trim()
  if (least && !/^\d+$/.test(least)) throw new Error('MIN_VERIFY_PAY is a number of lamports')
  const runner = new Runner({ client, signer, pool: e.POOL?.trim() || undefined, minVerifyPay: least ? BigInt(least) : undefined, everyMs: Number(e.EVERY_MS) || undefined, janitor: e.JANITOR !== '0', log })
  log(`runner ${signer.address}`); runner.start()
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { log('stopping after what is under way'); void runner.stop().then(() => process.exit(0)) })
} catch (e) { console.error(`error: ${(e as Error).message}`); process.exit(1) }
