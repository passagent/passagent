/**
 * Somebody else's chain in the place of our own: the flow test runs on devnet or mainnet with it, against programs that `tools/chain.ts up` has put there.
 *
 *   CLUSTER_URL=<node> CLUSTER=devnet node --env-file=.env.local --test e2e/flow.test.ts
 *   SITE=<address of a site that runs> …                                               with that site in the place of one of our own
 *   CLUSTER_URL=<node> CLUSTER=devnet node --env-file=.env.local e2e/cluster.ts        only brings home what earlier runs left behind
 *
 * DEV_PRIVATE_KEY pays. Every purse of a test has its key on disk before there is money in it (KEYS_DIR/test-<cluster>), so nothing is lost when a run breaks off:
 * the next one goes on with the same purses, and what they hold goes back at the end.
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createClient, memoryStore, type Signer } from '../packages/sdk/src/index.ts'
import { u32, u64, concat } from '../packages/sdk/src/bytes.ts'
import { readKeypair } from '../packages/sdk/src/node.ts'
import { SYSTEM } from '../packages/sdk/src/programs.ts'
import { createRpc, getAccount, getAccounts, type Rpc } from '../packages/sdk/src/rpc.ts'
import { asFail } from '../packages/sdk/src/fail.ts'
import { Sender, pause } from '../packages/sdk/src/send.ts'
import { keySigner } from '../packages/sdk/src/tx.ts'
import type { Address, Instruction } from '../packages/sdk/src/types.ts'
import { firstPool, newKey, readKey, saveKey, type People } from '../tools/chain.ts'

export interface Net { url: string; rpc: Rpc; pool: Address; people: People; keys: string; rich(sol?: number, name?: string): Promise<Signer>; stop(): Promise<void> }
const SOL = 1e9, transfer = (from: Address, to: Address, amount: bigint): Instruction => ({ programId: SYSTEM, accounts: [{ address: from, signer: true, writable: true }, { address: to, signer: false, writable: true }], data: concat(u32(2), u64(amount)) })
const say = (t: string) => console.log(`  ${t}`), sol = (l: bigint) => (Number(l) / SOL).toFixed(6)

/** `unit`: what one SOL of the local tests is here, in lamports. */
export async function joinCluster(o: { url: string; cluster: string; unit: bigint }): Promise<Net> {
  const rpc = createRpc(o.url, { patienceMs: 120_000 }), send = new Sender(rpc), base = process.env.KEYS_DIR || join(homedir(), 'keys/passagent'), keys = join(base, `test-${o.cluster}${process.env.PURSES ?? ""}`), file = (n: string) => join(keys, `${n}.json`)
  if (!process.env.DEV_PRIVATE_KEY) throw new Error('DEV_PRIVATE_KEY pays for the test and is not set'); mkdirSync(keys, { recursive: true, mode: 0o700 })
  const payer = await readKeypair(process.env.DEV_PRIVATE_KEY), own = (n: string) => keySigner(readKey(join(base, `${n}.json`))), people: People = { deployer: payer, service: await own('service'), runners: [await own('runner-1'), await own('runner-2')] }, pool = await firstPool(payer.address)
  if (!(await getAccount(rpc, pool))) throw new Error('the pool is not there: run tools/chain.ts up first')
  let n = 0, line: Promise<unknown> = Promise.resolve()
  const rich = async (units = 1, name = `purse-${++n}`): Promise<Signer> => {
    if (!existsSync(file(name))) saveKey(file(name), await newKey())
    const s = await keySigner(readKey(file(name))), want = BigInt(Math.round(units * Number(o.unit)))
    // one after the other: they all come out of the same pocket
    const mine = line.then(async () => { const has = (await getAccount(rpc, s.address))?.lamports ?? 0n; if (has < want) await send.send(payer, [transfer(payer.address, s.address, want - has)]) }); line = mine.catch(() => {}); await mine; return s
  }
  return { url: o.url, rpc, pool, people, keys, rich, stop: () => bringHome(o.url, payer, keys) }
}

/** Asks again while no node answers: there is money at the other end. */
const patient = async <T>(f: () => Promise<T>): Promise<T> => { for (let i = 0; ; i++) try { return await f() } catch (e) { if (i > 20 || asFail(e).code !== 'rpc_unavailable') throw e; await pause(3000) } }
/** Everything the purses can take back by now, and then what they hold. Work that is still judged stays, for the next time. */
export async function bringHome(url: string, payer: Signer, keys: string): Promise<void> {
  const rpc = createRpc(url, { patienceMs: 120_000 }), c = createClient({ rpcUrl: url, store: memoryStore() }), send = new Sender(rpc), before = (await getAccount(rpc, payer.address))?.lamports ?? 0n
  const purses = await Promise.all(readdirSync(keys).filter((f) => f.endsWith('.json')).map((f) => keySigner(readKey(join(keys, f))))), waiting = new Set<string>(), done = new Set<string>()
  for (let round = 0, moved = true; moved && round < 6; round++) {
    moved = false; waiting.clear()
    for (const s of purses) for (const [k, x] of (await patient(() => c.getAccount(s.address))).claimables.entries()) {
      // emptied by an earlier run: it needs something for the fees
      if (!k && ((await getAccount(rpc, s.address))?.lamports ?? 0n) < 100_000n) await patient(() => send.send(payer, [transfer(payer.address, s.address, 1_000_000n)]))
      // a node that is behind still lists what the last round took
      if (x.kind === 'reveal' || done.has(x.target)) continue
      const r = await (c as unknown as Record<string, (s: Signer, id: Address) => Promise<{ ok: boolean; error?: { code: string; text: string } }>>)[x.action]!(s, x.target)
      if (r.ok) { moved = true; done.add(x.target); say(`${x.kind} ${x.target}`) } else waiting.add(`${x.kind} ${x.target}: ${r.error!.code}`)
    }
  }
  const { accounts } = await getAccounts(rpc, purses.map((s) => s.address))
  // the payer signs first and pays the fee, so a purse can be emptied to the last lamport
  for (const [i, s] of purses.entries()) { const has = accounts[i]?.lamports ?? 0n; if (has) await patient(() => send.send({ address: payer.address, signTransaction: async (tx) => s.signTransaction(await payer.signTransaction(tx)) }, [transfer(s.address, payer.address, has)])) }
  for (const w of waiting) say(`still waiting: ${w}`)
  for (const s of purses) { const a = await patient(() => c.getAccount(s.address)); for (const j of a.posted) if (!['paid', 'returned'].includes(j.phase)) say(`still open: job ${j.id}, deadline ${new Date(j.deadline * 1000).toISOString()}`) }
  say(`${sol(((await getAccount(rpc, payer.address))?.lamports ?? 0n) - before)} SOL came home`)
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const url = process.env.CLUSTER_URL, cluster = process.env.CLUSTER; if (!url || !cluster || !process.env.DEV_PRIVATE_KEY) throw new Error('set CLUSTER_URL, CLUSTER and DEV_PRIVATE_KEY')
  await bringHome(url, await readKeypair(process.env.DEV_PRIVATE_KEY), join(process.env.KEYS_DIR || join(homedir(), 'keys/passagent'), `test-${cluster}${process.env.PURSES ?? ""}`))
}
