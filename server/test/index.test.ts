import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createClient } from 'escrow-sdk'
import { NATIVE_MINT } from 'escrow-sdk/programs'
import { RpcDown } from 'escrow-sdk/rpc'
import type { JobDraft } from 'escrow-sdk/types'
import type { World } from 'escrow-sdk/view'
import { readEnv } from '../src/env.ts'
import { Chain, LISTED, boot, day, listen, memory, until, who } from './kit.ts'

/** What a server says, except for what depends on the moment. */
const all = async (s: Awaited<ReturnType<typeof boot>>, w: World = s.index.world) => {
  const get = async (p: string) => JSON.parse(JSON.stringify(await s.get(p)), (k, v) => (k === 'asOfSlot' ? undefined : v))
  return Promise.all([...['stats', 'jobs?limit=200', 'workers', 'runners', 'pools', 'disputes', 'events?limit=200'].map((x) => `/api/v1/${x}`), ...[...w.jobs.keys()].sort().map((id) => `/api/v1/jobs/${id}`), ...[...w.subs.keys()].sort().map((id) => `/api/v1/submissions/${id}`), ...['ann', 'ben', 'poster', 'runner 3'].map((n) => `/api/v1/accounts/${who(n)}`)].map(get))
}
test('an index built from the chain says the same as the one that watched, and two servers share one database', async () => {
  const chain = new Chain(), db = await memory(), one = await boot(chain, {}, { db }), two = await boot(chain, {}, { db }), d = await day(chain, one.put)
  await one.synced(); await two.synced(); assert.deepEqual(await all(two), await all(one))
  // Accounts that are gone by now are only in the history.
  chain.pass(4000); chain.resolve(d.att); await chain.judge(d.c); chain.closeJob(d.paid); chain.closeSubmission(d.a); chain.closeSubmission(d.b); await one.synced(); await two.synced()
  assert.equal((await one.get(`/api/v1/jobs/${d.paid}`)).job.chainState, 'closed'); const before = await all(one); assert.deepEqual(await all(two), before)
  const rows = async () => Number((await db.query('select count(*) as n from events'))[0].n), n = await rows(); assert.equal(n, one.index.world.events.length); assert.equal(n, chain.txs.reduce((x, t) => x + t.logs.filter((l) => l.startsWith('Program data')).length, 0))
  await one.stop(); await two.stop()
  // One that starts on the same database reads almost nothing again.
  chain.calls = []; const three = await boot(chain, {}, { db }); await three.synced(); assert.deepEqual(await all(three), before); assert.ok(chain.calls.filter((c) => c === 'getTransaction').length < 5, 'transactions are read once'); assert.equal(await rows(), n); await three.stop()
  // And one with an empty database reads everything, but the files have to come from somewhere.
  const fresh = await memory(); for (const b of await db.query('select * from blobs')) await fresh.query('insert into blobs (hash, len, body, at, pinned) values ($1, $2, $3, $4, $5)', [b.hash, b.len, b.body, b.at, b.pinned])
  const four = await boot(chain, {}, { db: fresh }); await four.synced(); assert.deepEqual(await all(four), before); await four.stop(); await db.close(); await fresh.close()
})
test('a node that keeps the list of accounts to itself is no hindrance', async () => {
  const chain = new Chain(), one = await boot(chain), d = await day(chain, one.put); await one.synced(); chain.noProgramAccounts = true
  const two = await boot(chain); await two.synced(); const jobs = async (s: typeof one) => (await s.get(`/api/v1/jobs/${d.fight}`)).submissions[0].attestation; assert.deepEqual((await jobs(two)).votes, (await jobs(one)).votes); assert.equal(two.index.world.votes.size, 1); assert.deepEqual(await two.get('/api/v1/runners'), await one.get('/api/v1/runners')); await one.stop(); await two.stop()
})
test('one transaction that cannot be read holds nothing else up, and no event is lost', async () => {
  const chain = new Chain(), pool = await chain.createPool(), ask = chain.rpc; let shut = ''
  chain.rpc = async (method, params = []) => { if (method === 'getTransaction' && params[0] === shut) { chain.calls.push('refused'); throw new RpcDown('getTransaction: HTTP 429') } return ask(method, params) }
  const s = await boot(chain); await s.synced(); const jobs = [await chain.createJob({ pool })]; shut = chain.txs.at(-1)!.signature; chain.pass(30); for (let i = 0; i < 6; i++) jobs.push(await chain.createJob({ pool }))
  await until(() => chain.calls.filter((c) => c === 'refused').length > 3); assert.match(s.index.error ?? '', /429/)
  // The ones next to it are read once, what they wrote is there, and nobody is told that this index is up to date.
  const seen = () => s.index.world.events.filter((e) => e.type === 'job.created').length; await until(() => seen() === 6); const slot = s.index.world.slot; assert.ok(slot < chain.slot)
  shut = ''; await s.synced(); assert.equal(s.index.error, null); assert.equal(seen(), 7); assert.equal((await s.get('/api/v1/jobs')).items.length, 7); assert.equal(chain.calls.filter((c) => c === 'getTransaction').length, chain.txs.length); await s.stop()
})
test('before the programs are on the chain the site is up, says so and is calm', async () => {
  const chain = new Chain(); chain.deployed = false; const s = await boot(chain); await until(() => s.ready()); assert.equal((await s.call('/api/health')).status, 200)
  const p = await s.get('/api/v1/protocol'); assert.equal(p.core.live, false); assert.equal(p.defaults.poolId, null); assert.equal(p.core.verifiedBuildUrl, null); for (const x of ['jobs', 'workers', 'runners', 'events', 'disputes']) assert.deepEqual((await s.get(`/api/v1/${x}`)).items, []); assert.deepEqual(await s.get('/api/v1/pools'), []); assert.equal((await s.get('/api/v1/registry')).templates.length, LISTED.templates.length)
  await new Promise((r) => setTimeout(r, 400)); assert.equal(s.logs.filter((l) => l.startsWith('index:')).length, 1); assert.equal(chain.calls.includes('getProgramAccounts') || chain.calls.includes('getSignaturesForAddress'), false)
  chain.deployed = true; await until(() => s.index.live); assert.equal((await s.get('/api/v1/protocol')).core.live, true); await day(chain, s.put); await s.synced(); assert.equal((await s.get('/api/v1/stats')).jobsPaid, 1); await s.stop()
})
test('a node that does not answer: not ready at first, and no reason to go down later', async () => {
  const chain = new Chain(); chain.down = true; const s = await boot(chain); await new Promise((r) => setTimeout(r, 200)); const h = await s.call('/api/health'); assert.equal(h.status, 503); assert.equal((await h.json() as any).ok, false)
  assert.equal((await s.call('/api/v1/jobs')).status, 503); assert.equal((await s.call('/api/v1/protocol')).status, 200); assert.equal((await s.call('/')).status, 200); assert.equal(s.logs.filter((l) => l.includes('still trying')).length, 1)
  chain.down = false; await until(() => s.ready()); await day(chain, s.put); await s.synced(); chain.down = true; await until(() => s.index.error); const later = await s.call('/api/health'); assert.equal(later.status, 200); assert.equal((await later.json() as any).ok, false); assert.equal((await s.get('/api/v1/jobs')).items.length, 5); assert.deepEqual((await s.get(`/api/v1/accounts/${who('ann')}`)).balances, []); await s.stop()
})
test('a server that is told to stop while it starts stops', async () => {
  const chain = new Chain(); for (const wait of [0, 5, 20]) { const s = await boot(chain); await new Promise((r) => setTimeout(r, wait)); await s.stop(); const n = chain.calls.length; await new Promise((r) => setTimeout(r, 150)); assert.equal(chain.calls.length, n, 'nobody asks the chain any more') }
})
test('a failed transaction counts for nothing, whatever its log says', async () => {
  const chain = new Chain(), s = await boot(chain), pool = await chain.createPool(); chain.txs.push({ ...chain.txs.at(-1)!, signature: 'x'.repeat(80), index: 9, failed: true }); await chain.createJob({ pool }); await s.synced(); assert.equal((await s.get('/api/v1/events?types=pool.created')).items.length, 1); await s.stop()
})
test('the stream tells what happens, and picks up where it was cut', async () => {
  const chain = new Chain(), s = await boot(chain), pool = await chain.createPool(), job = await chain.createJob({ pool, deadline: 900 }); await s.synced()
  const ear = await listen(`${s.url}/api/v1/stream`), narrow = await listen(`${s.url}/api/v1/stream?job=${job}&types=submission.revealed`), other = await listen(`${s.url}/api/v1/stream?address=${who('ben')}`); assert.match(ear.res.headers.get('content-type')!, /^text\/event-stream/); await until(() => s.streams.open.size === 3)
  const a = await chain.commit(job, who('ann')); chain.pass(1); chain.reveal(a); await s.synced(); await until(() => ear.heard.length === 2); assert.deepEqual(ear.types(), ['submission.committed', 'submission.revealed']); await until(() => narrow.heard.length); assert.deepEqual(narrow.types(), ['submission.revealed']); assert.equal(other.heard.length, 0)
  const first = ear.heard[0]!; assert.equal(first.id, first.data.id); ear.stop(); await until(() => s.streams.open.size === 2); await chain.commit(job, who('ben')); await s.synced(); await until(() => other.heard.length === 1)
  const again = await listen(`${s.url}/api/v1/stream`, { 'last-event-id': first.id }); await until(() => again.heard.length === 2); assert.deepEqual(again.types(), ['submission.revealed', 'submission.committed'])
  // Nothing happens on the chain, but the time for an answer is over: whoever looks at the job hears of it.
  narrow.heard.length = 0; chain.pass(6100); await until(() => narrow.types().includes('clock')); await until(() => other.types().includes('clock')); const clock = again.heard.find((h) => h.data.type === 'clock'); assert.equal(clock?.id, ''); assert.equal(clock?.data.job, job); assert.equal((await s.get(`/api/v1/jobs/${job}`)).due[0].kind, 'expire_verdict')
  assert.equal((await s.call('/api/v1/stream', { headers: { 'last-event-id': 'nonsense' } })).status, 400); for (const e of [narrow, other, again]) e.stop(); await s.stop()
})
test('the stages of the opening: beta with a limit, no new jobs, closed for good, and locked', async () => {
  const chain = new Chain(); chain.immutable = false; const s = await boot(chain, { maxRewards: [{ token: 'SOL', amount: '1' }, { token: 'USDC', amount: '0.5' }, { token: 'NOPE', amount: '3' }] }), d = await day(chain, s.put); await s.synced()
  const look = async () => { s.index.at.facts = 0; await new Promise((r) => setTimeout(r, 250)); return s.get('/api/v1/protocol') }, client = () => createClient({ apiBase: `${s.url}/api` })
  const p = await look(); assert.ok(p.core.upgradeAuthority); assert.equal(p.core.closedAt, null); assert.deepEqual(p.params.maxRewards.map((m: any) => [m.mint.info.symbol, m.amount]), [['SOL', '1000000000'], ['USDC', '500000']]); assert.ok((await s.get('/api/v1/registry')).verifiers.every((v: any) => !v.immutable))
  const draft: JobDraft = { jobTypeId: 'formula.fit', title: 'x', description: '', tags: [], inputs: [], values: { rows: '1=1 2=3 3=6 4=10', maxLen: '24' }, checkBytes: null, rewardMint: NATIVE_MINT, rewardAmount: '1000000000', verifyPay: null, commitDeposit: null, poolId: d.pool, fuelLimit: null, deadline: chain.now + 86_400, verdictTimeoutSecs: null, parent: null, onlyWorker: null }
  const refused = async (o: Partial<JobDraft>) => { const q = await client().quotePostJob({ ...draft, ...o }); return q.ok ? null : q.fieldErrors.find((e) => e.key === 'reward') ?? null }
  assert.equal(await refused({}), null); assert.deepEqual(await refused({ rewardAmount: '1000000001' }), { key: 'reward', code: 'over_limit', text: 'During the beta a reward can be up to 1 SOL or 0.5 USDC.' })

  chain.closedAt = chain.now; const c = await look(); assert.deepEqual([c.core.live, c.core.closedAt], [true, chain.closedAt]); const q = await client().quotePostJob(draft); assert.ok(!q.ok && q.error.code === 'posting_closed')
  chain.closedAt = 0; assert.equal((await look()).core.closedAt, null, 'open again')
  // a node that has lost sight of the programs is wrong, unless they had stopped before
  chain.gone = true; assert.equal((await look()).core.live, true); chain.gone = false; chain.closedAt = chain.now; await look(); chain.gone = true; const e = await look(); assert.deepEqual([e.core.live, e.core.closedAt], [false, chain.closedAt]); assert.ok((await s.get('/api/v1/jobs')).items.length > 0, 'the history stays')
  assert.equal(s.logs.filter((l) => l === 'index: the programs were closed').length, 1); await s.stop()

  const other = new Chain(), t = await boot(other); await day(other, t.put); await t.synced(); const f = await t.get('/api/v1/protocol'); assert.equal(f.core.upgradeAuthority, null); assert.deepEqual(f.params.maxRewards, [], 'no limit once nobody can change the programs'); await t.stop()
  // a limit in tokens nobody knows yet is not the end of the limit
  const early = new Chain(); early.immutable = false; const u = await boot(early, { maxRewards: [{ token: 'TOKEN', amount: '50000' }] }); await u.synced(); assert.deepEqual((await u.get('/api/v1/protocol')).params.maxRewards.map((m: any) => m.mint.info.symbol), ['SOL', 'USDC']); await u.stop()
})
test('MAX_REWARDS: a list, none, or the usual one with a word in the log', () => {
  const read = (v?: string) => { const e = readEnv(v === undefined ? {} : { MAX_REWARDS: v }); return [e.maxRewards.map((m) => `${m.token} ${m.amount}`).join(), e.problems.length] }
  assert.deepEqual([read(), read('none'), read(' SOL : 2.5 , TOKEN:1000'), read('SOL=1'), read('SOL:1,,')], [['SOL 1,USDC 100', 0], ['', 0], ['SOL 2.5,TOKEN 1000', 0], ['SOL 1,USDC 100', 1], ['SOL 1', 0]])
})
