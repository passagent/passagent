/**
 * The stages of the opening with the tool that is used on mainnet, `tools/chain.ts`, on chains of our own: beta, lock, and the way back.
 * Part of `npm run test:chain`. The whole way back waits for a bond (six minutes) and runs with LONG=1; it needs the keys of the program addresses.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, renameSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createClient, memoryStore, type Signer } from '../packages/sdk/src/index.ts'
import { EMPTY_HASH, base58, hashOf, hex, u64 } from '../packages/sdk/src/bytes.ts'
import * as ix from '../packages/sdk/src/ix.ts'
import { packStateCheck } from '../packages/sdk/src/layout.ts'
import { STATE_VERIFIER, SYSTEM, pda } from '../packages/sdk/src/programs.ts'
import { Sender } from '../packages/sdk/src/send.ts'
import type { ActionResult, Instruction, JobDraft } from '../packages/sdk/src/types.ts'
import { startLocal, type Local } from '../tools/local.ts'
import { PROGRAMS, newKey } from '../tools/chain.ts'

const PORT = Number(process.env.E2E_PORT ?? 28899) - 400, KEYS = process.env.PROGRAM_KEYS ?? join(homedir(), 'keys/passagent'), SOL = 1_000_000_000n, have = PROGRAMS.every(([n]) => existsSync(join(KEYS, `${n}.json`)))
const ok = <T>(r: ActionResult<T>): T => { assert.ok(r.ok, r.ok ? '' : `${r.error.code} ${r.error.program ?? ''}: ${r.error.text}`); return r.value }
const chain = (net: Local, ...args: string[]) => chainWith({}, net, ...args)
const chainWith = (more: Record<string, string>, net: Local, ...args: string[]) => new Promise<{ code: number; out: string }>((done) => execFile(process.execPath, [new URL('../tools/chain.ts', import.meta.url).pathname, ...args, '--url', net.url], { env: { PATH: process.env.PATH, HOME: process.env.HOME, KEYS_DIR: net.keys, POOL_CHALLENGE_SECS: '60', POOL_VOTE_SECS: '300', POOL_UNBOND_SECS: '360', ...more }, maxBuffer: 1e7 }, (e, out, err) => done({ code: e ? 1 : 0, out: out + err })))
const balance = async (net: Local, a: string) => BigInt((await net.rpc('getBalance', [a, { commitment: 'confirmed' }])).value)
const pay = (from: string, to: string, amount: bigint): Instruction => { const data = new Uint8Array(12), v = new DataView(data.buffer); v.setUint32(0, 2, true); v.setBigUint64(4, amount, true); return { programId: SYSTEM, accounts: [{ address: from, signer: true, writable: true }, { address: to, signer: false, writable: true }], data } }
/** A job that anybody can bring to its end without a runner: this account has to hold 2 SOL. Built here, because only a server knows the kinds of jobs. */
async function post(net: Local, poster: Signer, target: string): Promise<string> {
  const nonce = BigInt(Date.now()), checkData = packStateCheck({ target, owner: null, mode: 1, offset: 0, len: 8, op: 2, value: hex(u64(2n * SOL)) }), h = hashOf('x')
  await new Sender(net.rpc, 400).send(poster, [await ix.createJob({ poster: poster.address, nonce, reward: 20_000_000n, verifyPay: 0n, commitDeposit: 1_000_000n, deadline: Math.floor(Date.now() / 1000) + 3600, verdictTimeoutSecs: 600, maxArtifactLen: 0, checkHash: hashOf(checkData), paramsHash: EMPTY_HASH, metaHash: h, parent: null, onlyWorker: null, checkData, verifier: STATE_VERIFIER, coin: null })])
  return pda.job(poster.address, nonce)
}
const draft: JobDraft = { jobTypeId: 'chain.condition', title: 'Fill this account', description: '', tags: [], inputs: [], values: {}, checkBytes: null, rewardMint: SYSTEM, rewardAmount: '20000000', verifyPay: null, commitDeposit: null, poolId: null, fuelLimit: null, deadline: 0, verdictTimeoutSecs: null, parent: null, onlyWorker: null }

test('beta, stop, reopen, lock: what each stage allows', async () => {
  const net = await startLocal({ port: PORT, settings: { challengeSecs: 60, voteSecs: 300, unbondDelaySecs: 360 } })
  try {
    const c = createClient({ rpcUrl: net.url, store: memoryStore(), pollMs: 400 }), fresh = () => createClient({ rpcUrl: net.url, store: memoryStore(), pollMs: 400 }), [poster, target] = await Promise.all([net.rich(3), net.rich(1)]) as [Signer, Signer]
    assert.match((await chain(net, 'status')).out, /stage +beta/); assert.equal((await c.getProtocol()).core.upgradeAuthority, net.people.deployer.address); assert.ok((await c.getRegistry()).verifiers.every((v) => !v.immutable))
    const jobId = await post(net, poster, target.address)

    const look = await chain(net, 'wind-down'); assert.equal(look.code, 0, look.out); assert.match(look.out, /It would stop new jobs first/); assert.match(look.out, /Nothing was sent/); assert.equal((await fresh().getProtocol()).core.closedAt, null)
    const stop = await chain(net, 'wind-down', '--send'); assert.equal(stop.code, 0, stop.out); assert.match(stop.out, new RegExp(`${jobId}.*until .*open job`)); assert.match(stop.out, /The programs stay until this is empty/)
    const closed = await fresh().postJob(poster, draft); assert.ok(!closed.ok && closed.error.code === 'posting_closed', JSON.stringify(closed)); assert.ok((await fresh().getProtocol()).core.live); await assert.rejects(post(net, poster, target.address), /New jobs/)
    const no = await chain(net, 'lock', '--send'); assert.equal(no.code, 1); assert.match(no.out, /run reopen first/)
    assert.equal((await chain(net, 'reopen', '--send')).code, 0); await post(net, poster, target.address)

    const ask = await chain(net, 'lock'); assert.match(ask.out, /cannot be undone/); assert.match(ask.out, /Nothing was sent/); const lock = await chain(net, 'lock', '--send'); assert.equal(lock.code, 0, lock.out); assert.match(lock.out, /stage +locked/)
    const after = fresh(); assert.equal((await after.getProtocol()).core.upgradeAuthority, null); assert.ok((await after.getRegistry()).verifiers.every((v) => v.immutable)); await post(net, poster, target.address)
    const never = await chain(net, 'wind-down', '--send'); assert.equal(never.code, 1); assert.match(never.out, /Nobody can stop or close them/); assert.match((await chain(net, 'lock', '--send')).out, /locked already/)
  } finally { await net.stop() }
})

test('a repair during the beta, with the key from the settings instead of a file', async () => {
  const net = await startLocal({ port: PORT, old: ['verifier_state'], settings: { challengeSecs: 60, voteSecs: 300, unbondDelaySecs: 360 } })
  try {
    const file = join(net.keys, 'deployer.json'), key = base58(Uint8Array.from(JSON.parse(readFileSync(file, 'utf8')) as number[])), mine = (...a: string[]) => chainWith({ DEV_PRIVATE_KEY: key }, net, ...a); renameSync(file, `${file}.away`)
    assert.match((await mine('status')).out, /verifier_state .*ANOTHER BUILD/); assert.match((await mine('lock', '--send')).out, /lock only what is there and what was built here/)
    const other = await chainWith({ DEV_PRIVATE_KEY: base58(await newKey()) }, net, 'upgrade', '--send'); assert.equal(other.code, 1); assert.match(other.out, /somebody else holds the key/)
    const before = await balance(net, net.people.deployer.address), look = await mine('upgrade'); assert.match(look.out, /in the place of verifier_state\. /); assert.match(look.out, /Nothing was sent/)
    const done = await mine('upgrade', '--send'); assert.equal(done.code, 0, done.out); assert.equal(done.out.match(/ANOTHER BUILD/g)?.length, 1, 'only before'); assert.ok(!done.out.includes(key)); assert.ok(before - (await balance(net, net.people.deployer.address)) < 3_000_000n, 'only fees')
    assert.match((await mine('upgrade')).out, /are the ones built here/)
    const [poster, target] = await Promise.all([net.rich(3), net.rich(1)]) as [Signer, Signer]; await post(net, poster, target.address)
    const wrong = await chainWith({ DEV_PRIVATE_KEY: 'x'.repeat(88) }, net, 'status'); assert.equal(wrong.code, 1); assert.match(wrong.out, /DEV_PRIVATE_KEY is not a private key/); assert.ok(!wrong.out.includes('xxxx'))
  } finally { await net.stop() }
})
test('the whole way back: what the opening took comes back', { skip: process.env.LONG !== '1' || !have }, async () => {
  const net = await startLocal({ port: PORT - 400, empty: true })
  try {
    for (const [n] of PROGRAMS) symlinkSync(join(KEYS, `${n}.json`), join(net.keys, `${n}.json`))
    const boss = net.people.deployer.address, start = await balance(net, boss); assert.match((await chain(net, 'status')).out, /not open yet/)
    const up = await chain(net, 'up', '--send'); assert.equal(up.code, 0, up.out); assert.match(up.out, /stage +beta/); const opened = start - (await balance(net, boss))
    const c = createClient({ rpcUrl: net.url, store: memoryStore(), pollMs: 400 }), [poster, worker, target] = await Promise.all([net.rich(3), net.rich(3), net.rich(1)]) as [Signer, Signer, Signer]
    const jobId = await post(net, poster, target.address); ok(await c.submitWork(worker, { jobId, artifact: new Uint8Array(0), actionInstructions: [pay(worker.address, target.address, SOL)] }))
    const first = await chain(net, 'wind-down', '--send'); assert.equal(first.code, 0, first.out); assert.match(first.out, /close the paid job/); assert.match(first.out, /ask for our bond/); assert.match(first.out, /Run this again after/)
    await new Promise((r) => setTimeout(r, 365_000))
    const last = await chain(net, 'wind-down', '--send'); assert.equal(last.code, 0, last.out); assert.match(last.out, /Done\./); const back = opened - (start - (await balance(net, boss)))
    console.log(`opening took ${opened} lamports, ${back} came back, ${opened - back} are gone`); assert.ok(opened - back < 20_000_000n, `${opened - back}`)
    assert.match((await chain(net, 'status')).out, /programs closed/); assert.equal((await createClient({ rpcUrl: net.url }).getProtocol()).core.live, false)
  } finally { await net.stop() }
})
