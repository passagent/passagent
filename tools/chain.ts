/**
 * The programs, the first pool and its runners on a cluster: what is there, what is missing, what it costs, and the steps that put it there.
 *
 *   node tools/chain.ts status --url <node>             looks, and never sends anything
 *   node tools/chain.ts up --url <node> --send          opens the beta: does what is missing, step by step; can be run again at any time
 *   node tools/chain.ts upgrade --url <node> --send     repairs during the beta: puts the build of this folder in the place of the one on the cluster
 *   node tools/chain.ts lock --url <node> --send        ends the beta for good: from then on nobody can change or close the three programs
 *   node tools/chain.ts wind-down --url <node> --send   ends it the other way: no new jobs, everybody gets their money back, the programs are closed
 *   node tools/chain.ts reopen --url <node> --send      takes jobs again, as long as the programs are not closed
 *
 * Without --send each of them only says what it would do. `wind-down` does what can be done now and names the next time to run it; --leave <address>
 * gives up on an account that can never be emptied.
 *
 * Keys are read from KEYS_DIR (default ~/keys/passagent): escrow_core, verifier_state, verifier_replay (the addresses of the programs), deployer
 * (pays, and may change or close the programs until `lock`), service (gets the service share of paid jobs), runner-1 and runner-2 (hold the bonds).
 * Missing ones of the last four are made by `keys`. DEV_PRIVATE_KEY (base58 or 64 numbers) takes the place of the deployer's file. Settings: SERVICE_BPS, POOL_LOCK_SOL, POOL_QUORUM_SOL, RUNNER_BOND_SOL, RUNNER_SPARE_SOL.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { base58, hex, unbase58 } from '../packages/sdk/src/bytes.ts'
import * as ix from '../packages/sdk/src/ix.ts'
import { readConfig, readPool, readRunner } from '../packages/sdk/src/layout.ts'
import { CORE, REPLAY_VERIFIER, SIZE, STATE_VERIFIER, SYSTEM, pda } from '../packages/sdk/src/programs.ts'
import { createRpc, getAccount, getAccounts, type Rpc } from '../packages/sdk/src/rpc.ts'
import { Sender, type Signer } from '../packages/sdk/src/send.ts'
import { keySigner } from '../packages/sdk/src/tx.ts'
import type { Address, Instruction } from '../packages/sdk/src/types.ts'
import { fill } from './fill.ts'
import { sweep } from './wind-down.ts'

const run = promisify(execFile), root = new URL('..', import.meta.url).pathname
export const PROGRAMS = [['escrow_core', CORE], ['verifier_state', STATE_VERIFIER], ['verifier_replay', REPLAY_VERIFIER]] as const
export const soOf = (name: string) => join(root, 'programs/target/deploy', `${name}.so`)
export const engineId = () => { const f = readdirSync(join(root, 'registry/engine')).filter((n) => /^[0-9a-f]{64}\.wasm$/.test(n)); if (f.length !== 1) throw new Error('registry/engine has to hold exactly one engine'); return f[0]!.slice(0, 64) }
const SOL = 1e9, lamports = (sol: number) => BigInt(Math.round(sol * SOL)), sol = (l: bigint) => (Number(l) / SOL).toFixed(6)
const num = (k: string, or: number) => { const v = process.env[k]; if (!v?.trim()) return or; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`${k} is not a number`); return n }
export const settings = () => ({ serviceBps: num('SERVICE_BPS', 0), lock: lamports(num('POOL_LOCK_SOL', 0.25)), quorum: lamports(num('POOL_QUORUM_SOL', 0.75)), bond: lamports(num('RUNNER_BOND_SOL', 0.75)), spare: lamports(num('RUNNER_SPARE_SOL', 0.05)), challengeSecs: num('POOL_CHALLENGE_SECS', 600), voteSecs: num('POOL_VOTE_SECS', 3600), unbondDelaySecs: num('POOL_UNBOND_SECS', 86_400), maxFuel: 20_000_000_000n, slashToPartyBps: 5000 })
export type Settings = ReturnType<typeof settings>

const keysDir = () => process.env.KEYS_DIR || join(homedir(), 'keys/passagent'), keyFile = (name: string) => join(keysDir(), `${name}.json`)
export const readKey = (file: string) => { const a = JSON.parse(readFileSync(file, 'utf8')) as number[]; if (!Array.isArray(a) || a.length !== 64) throw new Error(`${file} is not a key file`); return Uint8Array.from(a) }
export async function newKey(): Promise<Uint8Array> {
  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair, secret = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).slice(-32), open = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)), out = new Uint8Array(64)
  out.set(secret); out.set(open, 32); return out
}
export const saveKey = (file: string, key: Uint8Array) => writeFileSync(file, JSON.stringify([...key]), { mode: 0o600, flag: 'wx' })
/** The deployer from the settings, when it is there. What is wrong with it is said without the key. */
const devKey = (): Uint8Array | null => {
  const t = process.env.DEV_PRIVATE_KEY?.trim(); if (!t) return null
  try { const k = t.startsWith('[') ? Uint8Array.from(JSON.parse(t) as number[]) : unbase58(t); if (k.length === 64) return k } catch { /* said below */ }
  throw new Error('DEV_PRIVATE_KEY is not a private key of 64 bytes')
}
const signerOf = (name: string): Promise<Signer> => keySigner((name === 'deployer' && devKey()) || readKey(keyFile(name)))
/** The Solana tools take a key only as a file. One from the settings is put into memory for the time of the run and taken away after it. */
let lent = ''
const deployerFile = (): string => {
  const k = devKey(); if (!k) return keyFile('deployer'); if (lent) return lent
  const dir = mkdtempSync(join(existsSync('/dev/shm') ? '/dev/shm' : tmpdir(), 'deployer-')); lent = join(dir, 'key.json'); process.once('exit', () => rmSync(dir, { recursive: true, force: true })); for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => process.exit(130))
  saveKey(lent, k); return lent
}
export interface People { deployer: Signer; service: Signer; runners: Signer[] }

export interface Look { rpc: Rpc; programs: { name: string; id: Address; there: boolean; same: boolean | null; authority: Address | null; bytes: number; rent: bigint }[]; config: ReturnType<typeof readConfig> | null; pool: Address; poolThere: ReturnType<typeof readPool> | null; runners: { address: Address; bonded: bigint; balance: bigint }[]; deployer: { address: Address; balance: bigint } }
/** The first pool of the deployer. Its address is known before it exists. */
export const firstPool = (deployer: Address) => pda.pool(deployer, 0n)
export async function look(rpc: Rpc, who: { deployer: Address; runners: Address[] }): Promise<Look> {
  const pool = await firstPool(who.deployer), data = await Promise.all(PROGRAMS.map(([, id]) => pda.programData(id))), rents = await Promise.all(PROGRAMS.map(([n]) => rpc<number>('getMinimumBalanceForRentExemption', [readFileSync(soOf(n)).length + 45])))
  const { accounts: a } = await getAccounts(rpc, [await pda.config(), pool, ...data]), [config, p, ...code] = a
  const runners = await Promise.all(who.runners.map(async (r) => { const [x, own] = (await getAccounts(rpc, [await pda.runner(pool, r), r])).accounts; return { address: r, bonded: x?.owner === REPLAY_VERIFIER ? readRunner(x.data).bonded : 0n, balance: own?.lamports ?? 0n } }))
  return {
    rpc, pool, runners, deployer: { address: who.deployer, balance: (await getAccount(rpc, who.deployer))?.lamports ?? 0n },
    programs: PROGRAMS.map(([name, id], i) => { const file = readFileSync(soOf(name)), d = code[i]?.data; return { name, id, there: !!d, same: d ? hash(d.subarray(45)) === hash(file) : null, authority: d && d[12] === 1 ? base58(d.slice(13, 45)) : null, bytes: file.length, rent: BigInt(rents[i]!) } }),
    config: config?.owner === CORE ? readConfig(config.data) : null, poolThere: p?.owner === REPLAY_VERIFIER ? readPool(p.data) : null,
  }
}
/** Of the code without the zeros the loader may keep behind it. */
export const hash = (code: Uint8Array) => { let n = code.length; while (n && code[n - 1] === 0) n--; return hex(createHash('sha256').update(code.subarray(0, n)).digest()) }

/** What the missing steps take from the deployer, in lamports. */
export async function costs(l: Look, s: Settings): Promise<{ what: string; amount: bigint; back: string }[]> {
  const rent = async (n: number) => BigInt(await l.rpc<number>('getMinimumBalanceForRentExemption', [n])), out: { what: string; amount: bigint; back: string }[] = [], missing = l.programs.filter((p) => !p.there)
  for (const p of missing) out.push({ what: `${p.name}, ${p.bytes.toLocaleString('en-US')} bytes`, amount: p.rent + (await rent(36)), back: 'on wind-down, until the lock' })
  if (missing.length) out.push({ what: 'network cost of the deploy', amount: BigInt(missing.reduce((n, p) => n + Math.ceil(p.bytes / 1000) + 5, 0)) * 5000n, back: 'never' })
  if (!l.config) out.push({ what: 'config account', amount: await rent(SIZE.config), back: 'never' })
  if (!l.poolThere) out.push({ what: 'pool account', amount: await rent(SIZE.pool), back: 'never' })
  for (const [i, r] of l.runners.entries()) { if (r.bonded < s.bond) out.push({ what: `bond of runner ${i + 1}`, amount: s.bond - r.bonded + (r.bonded ? 0n : await rent(SIZE.runner)), back: 'on unbond, unless it is lost' }); if (r.balance < s.spare / 2n) out.push({ what: `working balance of runner ${i + 1}`, amount: s.spare, back: 'what is left of it' }) }
  return out
}

const transfer = (from: Address, to: Address, amount: bigint): Instruction => { const data = new Uint8Array(12), v = new DataView(data.buffer); v.setUint32(0, 2, true); v.setBigUint64(4, amount, true); return { programId: SYSTEM, accounts: [{ address: from, signer: true, writable: true }, { address: to, signer: false, writable: true }], data } }
/** One signature after the other on the same transaction. */
const together = (first: Signer, ...rest: Signer[]): Signer => ({ address: first.address, signTransaction: async (tx) => { let t = await first.signTransaction(tx); for (const s of rest) if (s.address !== first.address) t = await s.signTransaction(t); return t } })
/** The part after the programs are there. Does only what is missing. */
export async function furnish(rpc: Rpc, who: People, s: Settings, say: (t: string) => void, engine = engineId()): Promise<Address> {
  const send = new Sender(rpc, 400), l = await look(rpc, { deployer: who.deployer.address, runners: who.runners.map((r) => r.address) })
  if (!l.config) { say('initialize'); await send.send(together(who.deployer, who.service), [await ix.initialize({ payer: who.deployer.address, serviceDest: who.service.address, serviceBps: s.serviceBps, authority: who.deployer.address })]) }
  if (!l.poolThere) { say('create the pool'); await send.send(who.deployer, [await ix.createPool({ creator: who.deployer.address, nonce: 0n, coin: null, lockAmount: s.lock, challengeSecs: s.challengeSecs, voteSecs: s.voteSecs, unbondDelaySecs: s.unbondDelaySecs, quorumWeight: s.quorum, maxFuel: s.maxFuel, engineId: engine, slashToPartyBps: s.slashToPartyBps })]) }
  for (const [i, r] of who.runners.entries()) {
    const x = l.runners[i]!, more = s.bond > x.bonded ? s.bond - x.bonded : 0n, rent = x.bonded ? 0n : BigInt(await rpc<number>('getMinimumBalanceForRentExemption', [SIZE.runner])), need = more ? more + rent + s.spare : x.balance < s.spare / 2n ? s.spare : 0n
    if (need > 0n && x.balance < need) { say(`money for runner ${i + 1}`); await send.send(who.deployer, [transfer(who.deployer.address, r.address, need - (more ? x.balance : 0n))]) }
    if (more) { say(`bond of runner ${i + 1}`); await send.send(r, [await ix.bond({ authority: r.address, pool: l.pool, coin: null, amount: more })]) }
  }
  return l.pool
}

/**
 * Writes a program, new or in the place of another build. A broken off one goes on where it stopped, because the half written account has a key of its own that is kept.
 * First straight to the validators, which takes seconds. Where that does not get through, over the node, at the pace a public one allows (tools/fill.ts), which takes minutes.
 */
async function write(url: string, name: string, program = keyFile(name)) {
  const buffer = keyFile(`buffer-${name}`), near = /\/\/(127\.0\.0\.1|localhost)\b/.test(url), price = process.env.DEPLOY_CU_PRICE || '1000'; if (!existsSync(buffer)) saveKey(buffer, await newKey())
  const tool = (tries: number, ...more: string[]) => new Promise<boolean>((yes, no) => spawn('solana', ['program', 'deploy', soOf(name), '--program-id', program, '--buffer', buffer, '--keypair', deployerFile(), '--upgrade-authority', deployerFile(), '--url', url, '--max-sign-attempts', `${tries}`, '--with-compute-unit-price', price, ...more], { stdio: 'inherit' }).on('exit', (c) => yes(c === 0)).on('error', no))
  if (near ? await tool(30, '--use-rpc') : !process.env.DEPLOY_PACE_MS && (await tool(5))) return
  if (!near) {
    console.log('  slowly, over the node'); await fill({ rpc: createRpc(url, { patienceMs: 120_000 }), quick: createRpc(url, { patienceMs: 0 }), payer: devKey() ?? readKey(keyFile('deployer')), buffer: readKey(buffer), code: readFileSync(soOf(name)), price: BigInt(price), paceMs: num('DEPLOY_PACE_MS', 850), say: (t) => console.log(`  ${t}`) })
    if (await tool(30, '--use-rpc')) return
  }
  throw new Error(`writing ${name} stopped. Run the same command again to go on, or take back what is in the half written account: solana program close --buffers --keypair <the deployer's key file> --url ${url}`)
}
async function deploy(url: string, l: Look, say: (t: string) => void) {
  for (const p of l.programs) {
    if (p.there) { if (!p.same) throw new Error(`${p.name} on the cluster is not the one built here. To put this build in its place: upgrade`); continue }
    say(`deploy ${p.name}`); await write(url, p.name)
  }
}
const day = (t: number) => `${new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
const stageOf = (l: Look) => { const there = l.programs.filter((p) => p.there).length; return l.config?.closedAt ? `winding down, no new jobs since ${day(l.config.closedAt)}${there ? '' : ', programs closed'}` : there < 3 || !l.config ? 'not open yet' : l.programs.some((p) => p.authority) ? 'beta, the programs can still be changed' : 'locked, nobody can change the programs' }
function print(l: Look, s: Settings, lines: Awaited<ReturnType<typeof costs>>) {
  for (const p of l.programs) console.log(`${p.name.padEnd(16)} ${p.id}  ${p.there ? `there, ${p.same ? 'the build in this folder' : 'ANOTHER BUILD'}, ${p.authority ? `can be changed by ${p.authority}` : 'final, nobody can change it'}` : 'missing'}`)
  console.log(`config           ${l.config ? `there, service share ${l.config.serviceBps / 100}% to ${l.config.serviceDest}` : 'missing'}`)
  console.log(`pool             ${l.pool}  ${l.poolThere ? `there, lock ${sol(l.poolThere.lockAmount)} SOL, quorum ${sol(l.poolThere.quorumWeight)} SOL` : 'missing'}`)
  for (const [i, r] of l.runners.entries()) console.log(`runner ${i + 1}         ${r.address}  bond ${sol(r.bonded)} SOL, balance ${sol(r.balance)} SOL`)
  console.log(`deployer         ${l.deployer.address}  balance ${sol(l.deployer.balance)} SOL`)
  console.log(`stage            ${stageOf(l)}`)
  if (l.config?.closedAt) return
  if (!lines.length) return console.log('\nNothing is missing.')
  console.log('\nStill to pay:'); for (const x of lines) console.log(`  ${x.what.padEnd(34)} ${sol(x.amount).padStart(11)} SOL   back: ${x.back}`)
  const all = lines.reduce((n, x) => n + x.amount, 0n), buffer = l.programs.filter((p) => !p.there).reduce((n, p) => (p.rent > n ? p.rent : n), 0n)
  console.log(`  ${'together'.padEnd(34)} ${sol(all).padStart(11)} SOL`); if (l.deployer.balance < all) console.log(`  The deployer needs ${sol(all - l.deployer.balance)} SOL more.`)
  if (buffer) console.log(`  The largest program needs ${sol(buffer)} SOL while it is written. That money becomes the program's own deposit.`)
  if (s.bond < s.quorum) console.log('  Each runner should hold at least the quorum, or it cannot decide a dispute about the other one.')
}

/** The orderly end, as far as it can go now. */
async function end(url: string, who: People, l: Look, send: boolean, leave: Address[]) {
  const { rpc } = l, say = (t: string) => console.log(`> ${t}`), purses = [who.deployer, ...who.runners, who.service], worth = async () => (await getAccounts(rpc, purses.map((p) => p.address))).accounts.reduce((n, a) => n + (a?.lamports ?? 0n), 0n), before = await worth(), open = l.programs.filter((p) => p.there)
  if (!l.config || !open.length) return console.log('\nThere is nothing to close.')
  if (open.some((p) => !p.authority)) throw new Error('the programs are locked. Nobody can stop or close them any more')
  if (open.length === 3) {
    if (send && !l.config.closedAt) { say('no new jobs from now on'); await new Sender(rpc, 400).send(who.deployer, [await ix.setClosed({ authority: who.deployer.address, closed: true })]) }
    const r = await sweep({ rpc, caller: who.deployer, own: who.runners, leave, send, say })
    if (!send) { console.log(`\n${l.config.closedAt ? '' : 'It would stop new jobs first. '}${r.could.length ? 'It would do now:' : 'Nothing can be done right now.'}`); for (const x of r.could) console.log(`  ${x}`) }
    if (r.left.length) {
      console.log('\nStill open:'); for (const x of r.left) console.log(`  ${x.address.padEnd(44)} ${sol(x.lamports).padStart(12)} SOL  ${x.at ? `until ${day(x.at)}` : ''.padEnd(26)}  ${x.what}`)
      const next = r.left.flatMap((x) => (x.at && x.at > r.now ? [x.at] : [])).sort((a, b) => a - b)[0]; console.log(`\nThe programs stay until this is empty, because they hold money of others. ${next ? `Run this again after ${day(next)}.` : ''} Keep the runners on while jobs are open.`)
    }
    if (!send) return console.log('\nNothing was sent. Add --send to do it.')
    if (r.left.length) return
  } else if (!send) return console.log(`\nIt would close ${open.map((p) => p.name).join(', ')}. Add --send to do it.`)
  // the escrow last: as long as it is there, the stop of new jobs can be read
  for (const p of [...open].reverse()) { say(`close ${p.name}`); await run('solana', ['program', 'close', p.id, '--bypass-warning', '--authority', deployerFile(), '--recipient', who.deployer.address, '--keypair', deployerFile(), '--url', url]) }
  for (const [i, r] of who.runners.entries()) { const has = (await getAccount(rpc, r.address))?.lamports ?? 0n; if (has > 5000n) { say(`what is left with runner ${i + 1}`); await new Sender(rpc, 400).send(who.deployer.address === r.address ? r : together(who.deployer, r), [transfer(r.address, who.deployer.address, has)]) } }
  const now = await worth(); console.log(`\nDone. ${sol(now - before)} SOL came back in this run; the deployer holds ${sol((await getAccount(rpc, who.deployer.address))?.lamports ?? 0n)} SOL. The addresses of the programs cannot be used again.`)
}

async function main() {
  const { positionals: [cmd = 'status'], values: o } = parseArgs({ allowPositionals: true, options: { url: { type: 'string' }, send: { type: 'boolean', default: false }, leave: { type: 'string', multiple: true, default: [] } } })
  if (cmd === 'keys') { mkdirSync(keysDir(), { recursive: true, mode: 0o700 }); for (const n of ['deployer', 'service', 'runner-1', 'runner-2']) { if (!existsSync(keyFile(n))) saveKey(keyFile(n), await newKey()); console.log(n.padEnd(10), (await signerOf(n)).address) } return }
  if (!o.url) throw new Error('give the node with --url')
  const who: People = { deployer: await signerOf('deployer'), service: await signerOf('service'), runners: [await signerOf('runner-1'), await signerOf('runner-2')] }, rpc = createRpc(o.url, { patienceMs: 120_000 }), s = settings(), see = () => look(rpc, { deployer: who.deployer.address, runners: who.runners.map((r) => r.address) }), l = await see(), lines = await costs(l, s)
  print(l, s, lines)
  if (cmd === 'status') return
  if (cmd === 'wind-down') return end(o.url, who, l, o.send, o.leave)
  if (cmd === 'lock') {
    const open = l.programs.filter((p) => p.authority), there = (await getAccounts(rpc, await Promise.all(open.map((p) => pda.programData(p.id))))).accounts.reduce((n, a) => n + (a?.lamports ?? 0n), 0n)
    if (!l.config || l.programs.some((p) => !p.there || !p.same)) throw new Error('lock only what is there and what was built here')
    if (l.config.closedAt) throw new Error('new jobs are stopped. After a lock nobody could allow them again: run reopen first')
    if (!open.length) return console.log('\nThe programs are locked already.')
    console.log(`\nThis cannot be undone. Nobody will be able to change, repair or close ${open.map((p) => p.name).join(', ')}, and the ${sol(there)} SOL in ${open.length === 1 ? 'it stays' : 'them stay'} there for good.`)
    console.log('Do it after an outside review, and when others keep more in open jobs than that.')
  }
  const old = l.programs.filter((p) => p.there && !p.same)
  if (cmd === 'upgrade') {
    if (old.some((p) => p.authority !== who.deployer.address)) throw new Error('somebody else holds the key to change this, or nobody does')
    if (!old.length) return console.log('\nThe programs on the cluster are the ones built here.')
    console.log(`\nIt puts the build of this folder in the place of ${old.map((p) => p.name).join(', ')}. Jobs that are open go on under the new code. While it writes, up to ${sol(old.reduce((n, p) => (p.rent > n ? p.rent : n), 0n))} SOL are lent and come back.`)
  }
  if (!o.send) return console.log('\nNothing was sent. Add --send to do it.')
  const say = (t: string) => console.log(`> ${t}`)
  if (cmd === 'up') {
    if (l.config?.closedAt) throw new Error('the beta is being wound down. To take jobs again: reopen')
    const all = lines.reduce((n, x) => n + x.amount, 0n); if (l.deployer.balance < all) throw new Error('the deployer does not hold enough')
    await deploy(o.url, l, say); await furnish(rpc, who, s, say); const now = await see(); console.log(); print(now, s, await costs(now, s)); console.log(`\nSet DEFAULT_POOL=${now.pool} on the server.`)
  } else if (cmd === 'upgrade') { for (const p of old) { say(`upgrade ${p.name}`); await write(o.url, p.name, p.id) } const now = await see(); console.log(); print(now, s, []); if (now.programs.some((p) => !p.same)) throw new Error('the cluster still shows another build')
  } else if (cmd === 'lock') {
    // the escrow last: it takes a verifier that can be changed only as long as it can be changed itself
    for (const p of [...l.programs].reverse()) if (p.authority) { say(`make ${p.name} final`); await run('solana', ['program', 'set-upgrade-authority', p.id, '--final', '--upgrade-authority', deployerFile(), '--keypair', deployerFile(), '--url', o.url]) }
    print(await see(), s, [])
  } else if (cmd === 'reopen') { if (!l.config?.closedAt) return console.log('\nJobs are taken already.'); say('take new jobs again'); await new Sender(rpc, 400).send(who.deployer, [await ix.setClosed({ authority: who.deployer.address, closed: false })]); print(await see(), s, []) }
  else throw new Error(`there is no command "${cmd}"`)
}
if (process.argv[1] === new URL(import.meta.url).pathname) main().catch((e: Error) => { console.error(`error: ${e.message}`); process.exit(1) })
