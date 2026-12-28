/**
 * A chain of one's own on this machine, with the programs, the pool and two bonded runners, for trying things out and for the tests.
 *   node tools/local.ts [--port 28899] [--keys <folder>]     runs until it is stopped
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { base64, concat, key, u32, u64, u8 } from '../packages/sdk/src/bytes.ts'
import { LOADER, pda } from '../packages/sdk/src/programs.ts'
import { createRpc, type Rpc } from '../packages/sdk/src/rpc.ts'
import { keySigner } from '../packages/sdk/src/tx.ts'
import type { Signer } from '../packages/sdk/src/send.ts'
import type { Address } from '../packages/sdk/src/types.ts'
import { PROGRAMS, firstPool, furnish, newKey, saveKey, settings, soOf, type People, type Settings } from './chain.ts'

/** A program as the loader leaves it after a deploy. The validator's own option for "nobody may change it" writes the zero address instead of nobody, which is not what a cluster holds. */
async function genesis(file: string, id: Address, elf: Uint8Array, authority: Address | null): Promise<string[]> {
  const data = await pda.programData(id), put = (address: Address, bytes: Uint8Array, executable: boolean) => { const f = `${file}-${executable ? 'program' : 'data'}.json`; writeFileSync(f, JSON.stringify({ pubkey: address, account: { lamports: 10_000_000_000, data: [base64(bytes), 'base64'], owner: LOADER, executable, rentEpoch: 0, space: bytes.length } })); return ['--account', address, f] }
  return [...put(id, concat(u32(2), key(data)), true), ...put(data, concat(u32(3), u64(0), u8(authority ? 1 : 0), authority ? key(authority) : new Uint8Array(32), elf), false)]
}

export interface Local { url: string; rpc: Rpc; pool: Address; people: People; keys: string; rich(sol?: number, name?: string): Promise<Signer>; stop(): Promise<void> }
export async function startLocal(o: { port?: number; settings?: Partial<Settings>; /** As after the lock: nobody can change the programs. */ locked?: boolean; /** Without the programs, the pool and the runners. */ empty?: boolean; /** Names of programs that are there in another build. */ old?: string[]; say?: (t: string) => void } = {}): Promise<Local> {
  const port = o.port ?? 28899, dir = mkdtempSync(join(tmpdir(), 'jobs-chain-')), keys = join(dir, 'keys'), url = `http://127.0.0.1:${port}`, rpc = createRpc(url), make = async (name: string) => { const k = await newKey(); saveKey(join(keys, `${name}.json`), k); return keySigner(k) }; mkdirSync(keys, { mode: 0o700 })
  const people: People = { deployer: await make('deployer'), service: await make('service'), runners: [await make('runner-1'), await make('runner-2')] }
  const node: ChildProcess = spawn('solana-test-validator', ['--reset', '--quiet', '--ledger', join(dir, 'ledger'), '--rpc-port', `${port}`, '--faucet-port', `${port + 7}`, '--gossip-port', `${port + 100}`, '--dynamic-port-range', `${port + 101}-${port + 160}`, '--limit-ledger-size', '50000000', '--mint', people.deployer.address,
    ...(o.empty ? [] : await Promise.all(PROGRAMS.map(([name, id]) => genesis(join(dir, name), id, concat(new Uint8Array(readFileSync(soOf(name))), new Uint8Array(o.old?.includes(name) ? [1] : [])), o.locked ? null : people.deployer.address)))).flat()], { stdio: ['ignore', 'ignore', 'inherit'] })
  let gone = false; node.on('exit', () => { gone = true })
  const stop = async () => { if (!gone) { const end = new Promise((r) => node.once('exit', r)); node.kill('SIGINT'); await Promise.race([end, new Promise((r) => setTimeout(r, 5000))]); if (!gone) node.kill('SIGKILL') } rmSync(dir, { recursive: true, force: true }) }
  try {
    for (let i = 0; ; i++) { if (gone) throw new Error('the validator did not start'); try { if ((await rpc<number>('getSlot', [{ commitment: 'confirmed' }])) > 2) break } catch { /* not yet */ } if (i > 150) throw new Error('the validator does not answer'); await new Promise((r) => setTimeout(r, 200)) }
    const pool = o.empty ? await firstPool(people.deployer.address) : await furnish(rpc, people, { ...settings(), spare: 2_000_000_000n, bond: 5_000_000_000n, ...o.settings }, o.say ?? (() => {}))
    const rich = async (sol = 10, name = `user-${Math.random().toString(36).slice(2, 8)}`) => {
      const s = await make(name); await rpc('requestAirdrop', [s.address, sol * 1e9])
      for (let i = 0; i < 100; i++) { if ((await rpc('getBalance', [s.address, { commitment: 'confirmed' }])).value > 0) return s; await new Promise((r) => setTimeout(r, 200)) }
      throw new Error('no airdrop')
    }
    return { url, rpc, pool, people, keys, rich, stop }
  } catch (e) { await stop(); throw e }
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const { values: v } = parseArgs({ options: { port: { type: 'string' }, challenge: { type: 'string' }, vote: { type: 'string' } } })
  const l = await startLocal({ port: Number(v.port ?? 28899), settings: { ...(v.challenge ? { challengeSecs: Number(v.challenge) } : {}), ...(v.vote ? { voteSecs: Number(v.vote) } : {}) }, say: (t) => console.log(`> ${t}`) })
  const me = await l.rich(100, 'me')
  console.log(JSON.stringify({ url: l.url, pool: l.pool, keys: l.keys, me: me.address }))
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => void l.stop().then(() => process.exit(0)))
}
