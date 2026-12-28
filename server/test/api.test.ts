import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { CORE } from 'escrow-sdk/programs'
import { Chain, ENGINE, LISTED, boot, day, until, webDir, who } from './kit.ts'
import { misfit } from './shape.ts'

const chain = new Chain(); let s: Awaited<ReturnType<typeof boot>>, d: Awaited<ReturnType<typeof day>>
before(async () => { s = await boot(chain); d = await day(chain, s.put); await s.synced() })
after(() => s.stop())
const fits = async (name: string, path: string) => { const r = await s.call(path), v = await r.json() as any; assert.equal(r.status, 200, `${path}: ${JSON.stringify(v)}`); assert.deepEqual(misfit(name, v), [], path); return v }
const refuses = async (status: number, path: string, init?: RequestInit) => { const r = await s.call(path, init), v = await r.json() as any; assert.equal(r.status, status, path); assert.deepEqual(Object.keys(v), ['error']); assert.equal(typeof v.error.code, 'string'); assert.ok(v.error.text.endsWith('.')); return { r, v } }

test('every route answers in the shape of the interface', async () => {
  const h = await fits('Health', '/api/health'); assert.equal(h.ok, true)
  const p = await fits('ProtocolInfo', '/api/v1/protocol'); assert.equal(p.core.live, true); assert.equal(p.core.programId, CORE); assert.equal(p.core.upgradeAuthority, null); assert.equal(p.defaults.poolId, d.pool); assert.equal(p.engine.id, ENGINE); assert.equal(p.tokenMint, null); assert.equal(p.xUrl, null); assert.equal(p.core.verifiedBuild, 'verified'); assert.equal(p.slot.msPerSlot, 200)
  const r = await fits('Registry', '/api/v1/registry'); assert.equal(r.version, LISTED.version); assert.equal(r.templates.length, LISTED.templates.length); assert.equal(r.pools.length, 1); assert.equal(r.verifiers.length, 2)
  const st = await fits('Stats', '/api/v1/stats'); assert.deepEqual([st.jobsOpen, st.jobsPaid, st.jobsReturned, st.submissions, st.passed, st.runners], [3, 1, 1, 4, 1, 3])
  const l = await fits('JobPage', '/api/v1/jobs'); assert.equal(l.items.length, 5); assert.deepEqual(l.counts, { paid: 1, returned: 1, checking: 1, open: 2 })
  for (const id of [d.paid, d.back, d.fight, d.state, d.open]) await fits('JobDetail', `/api/v1/jobs/${id}`)
  for (const id of [d.a, d.b, d.gone, d.c]) await fits('SubmissionDetail', `/api/v1/submissions/${id}`)
  assert.equal((await fits('Page<SubmissionDetail>', '/api/v1/disputes')).items[0].submission.id, d.c); assert.equal((await fits('Page<SubmissionDetail>', `/api/v1/disputes?pool=${who('x')}`)).items.length, 0)
  assert.equal((await fits('Page<Worker>', '/api/v1/workers?sort=recent')).items.length, 2); const w = await fits('WorkerDetail', `/api/v1/workers/${who('ann')}`); assert.deepEqual([w.worker.passed, w.worker.earned[0].amount, w.worker.jobTypes], [1, '100000000', ['ledger.reconcile']])
  await fits('PoolInfo[]', '/api/v1/pools'); assert.equal((await fits('Page<Runner>', `/api/v1/runners?pool=${d.pool}&limit=2`)).items.length, 2); assert.equal((await fits('RunnerDetail', `/api/v1/runners/${d.run[0]}`)).recent.length, 2)
  chain.others.set(who('ann'), { owner: '11111111111111111111111111111111', lamports: 42n, data: new Uint8Array(0) })
  const a = await fits('AccountView', `/api/v1/accounts/${who('ann')}`); assert.equal(a.submissions.length, 2); assert.equal(a.balances[0].amount, '42'); assert.deepEqual(a.pendingReveals, []); await fits('AccountView', `/api/v1/accounts/${who('runner 3')}`); await fits('AccountView', `/api/v1/accounts/${who('nobody')}`)
  const e = await fits('Page<ChainEvent>', '/api/v1/events?limit=200'); assert.equal(e.items[0].type, 'job.created'); assert.match(e.items[0].id, /^\d+:\d+:\d+$/); assert.equal(e.items[0].data.job, undefined)
})
test('a job says what it is about', async () => {
  const { job, submissions, timeline, blobs, due } = await s.get(`/api/v1/jobs/${d.paid}`)
  assert.equal(job.meta.title, 'Rebuild the cost table'); assert.equal(job.meta.inputs[0].preview, 'hosting 640\ndomains 200\naudit 1000\n'); assert.equal(job.jobType.known, true); assert.equal(job.check.template.info.id, 'table.sums'); assert.deepEqual(job.check.params, { total: '1840' }); assert.equal(job.check.ruleText, 'Rows add up to 1840'); assert.equal(job.winner.worker, who('ann'))
  assert.equal(submissions[0].verdict.outputText, 'Rows add up to 1,840'); assert.equal(submissions[0].artifact.available, true); assert.equal(submissions[0].attestation.proposed.runner, who('runner 1')); assert.equal(submissions[1].state, 'void'); assert.deepEqual(timeline.map((t: any) => t.what), ['job.created', 'submission.committed', 'submission.committed', 'submission.revealed', 'verdict.proposed', 'submission.passed', 'job.paid']); assert.equal(timeline[4].note, 'Rows add up to 1,840')
  assert.ok(blobs.meta.available && blobs.check.available && blobs.params.available); assert.deepEqual(due, []); const file = await s.call(job.meta.inputs[0].url); assert.equal(await file.text(), 'hosting 640\ndomains 200\naudit 1000\n')
  const { check } = (await s.get(`/api/v1/jobs/${d.state}`)).job; assert.equal(check.state.mode, 'lamports'); assert.match(check.ruleText, /holds at least 0\.00000001 SOL$/)
})
test('filters, sorting and pages', async () => {
  const ids = async (q: string) => (await s.get(`/api/v1/jobs?${q}`)).items.map((j: any) => j.id)
  assert.deepEqual(await ids('phases=paid,returned'), [d.back, d.paid]); assert.deepEqual(await ids('q=cost+table&phases=checking'), [d.fight]); assert.deepEqual(await ids('sort=reward&limit=1'), [d.fight]); assert.deepEqual(await ids(`openTo=anyone&phases=open`), [d.state]); assert.equal((await ids(`openTo=${who('ann')}&phases=open`)).length, 2); assert.equal((await ids('jobTypes=ledger.reconcile')).length, 3); assert.equal((await ids('knownOnly=true')).length, 5); assert.deepEqual(await ids(`poster=${who('nobody')}`), [])
  const one = await s.get('/api/v1/jobs?limit=2'), two = await s.get(`/api/v1/jobs?limit=2&cursor=${one.next}`), three = await s.get(`/api/v1/jobs?limit=2&cursor=${two.next}`); assert.equal(new Set([...one.items, ...two.items, ...three.items].map((j: any) => j.id)).size, 5); assert.equal(three.next, null)
  assert.deepEqual((await s.get(`/api/v1/events?submission=${d.a}`)).items.map((e: any) => e.type), ['job.paid', 'submission.passed', 'verdict.proposed', 'submission.revealed', 'submission.committed']); assert.equal((await s.get(`/api/v1/events?address=${who('runner 3')}&types=verdict.voted`)).items.length, 1)
})
test('what makes no sense is refused in one shape', async () => {
  for (const p of ['/api/v1/jobs?limit=0', '/api/v1/jobs?limit=x', '/api/v1/jobs?sort=best', '/api/v1/jobs?poster=me', '/api/v1/jobs?mints=a,b', '/api/v1/jobs?cursor=none', '/api/v1/jobs?knownOnly=maybe', '/api/v1/jobs/short', '/api/v1/events?cursor=12', '/api/v1/events?job=x', '/api/v1/workers?sort=x', '/api/v1/stream?address=x', `/api/v1/jobs?q=${'x'.repeat(300)}`]) assert.equal((await refuses(400, p)).v.error.code, 'bad_request')
  for (const p of [`/api/v1/jobs/${who('none')}`, `/api/v1/submissions/${who('none')}`, `/api/v1/workers/${who('none')}`, `/api/v1/runners/${who('none')}`, '/api/v1/none', '/api', '/api/v2/jobs', `/api/v1/blobs/${'0'.repeat(64)}`, '/api/v1/blobs/xyz']) assert.equal((await refuses(404, p)).v.error.code, 'not_found')
  await refuses(501, '/api/v1/webhooks', { method: 'POST' }); await refuses(404, '/api/v1/jobs', { method: 'POST' }); assert.equal((await s.call('/api/v1/jobs?limit=999')).status, 200)
})
test('other sites may read, and answers are compressed', async () => {
  const r = await s.call('/api/v1/jobs', { headers: { origin: 'https://example.org', 'accept-encoding': 'br' } }); assert.equal(r.headers.get('access-control-allow-origin'), '*'); assert.equal(r.headers.get('content-encoding'), 'br'); assert.equal(r.headers.get('cache-control'), 'no-store')
  const o = await s.call('/api/v1/blobs', { method: 'OPTIONS' }); assert.equal(o.status, 204); assert.match(o.headers.get('access-control-allow-methods')!, /PUT/)
})
test('a job is found before the index has read its transaction', async () => {
  chain.deployed = true; const every = s.index.every; s.index.every = 60_000; await new Promise((r) => setTimeout(r, 200))
  try { const id = await chain.createJob({ pool: d.pool, nonce: 900n }); assert.equal((await s.call(`/api/v1/jobs/${id}`)).status, 200); assert.deepEqual(misfit('JobDetail', await s.get(`/api/v1/jobs/${id}`)), []) } finally { s.index.every = every }
  await s.synced()
})

test('the programs an agent runs come from the site until they have a name of their own', async () => {
  const dir = webDir(); mkdirSync(join(dir, 'pkg')); for (const k of ['cli', 'mcp', 'sdk']) writeFileSync(join(dir, 'pkg', `thing-${k}.tgz`), `packed ${k}`)
  const own = await boot(new Chain(), { webDir: dir, siteUrl: 'https://example.org', packages: { sdk: '', cli: '', mcp: '@some/mcp' } })
  assert.deepEqual((await own.get('/api/v1/protocol')).packages, { sdk: 'https://example.org/pkg/thing-sdk.tgz', cli: 'https://example.org/pkg/thing-cli.tgz', mcp: '@some/mcp' })
  const r = await own.call('/pkg/thing-cli.tgz'); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/gzip'); assert.equal(await r.text(), 'packed cli'); assert.ok(!/immutable/.test(r.headers.get('cache-control') ?? ''))
})

test('pages of the www address move to the main one, questions are answered at both', async () => {
  const s = await boot(new Chain(), { siteUrl: 'https://example.org' }); await until(() => s.ready())
  const ask = (path: string, host: string) => new Promise<[number, string | undefined]>((ok, no) => { const q = request(s.url + path, { headers: { host } }, (r) => { r.resume(); ok([r.statusCode!, r.headers.location]) }); q.on('error', no); q.end() })
  assert.deepEqual(await ask('/jobs?phase=open', 'WWW.example.org'), [301, 'https://example.org/jobs?phase=open'])
  // What stands for another site in the path does not lead there.
  for (const p of ['//evil.example/x', '/%2f%2fevil.example', '/\\evil.example']) assert.ok((await ask(p, 'www.example.org'))[1]!.startsWith('https://example.org/'), p)
  assert.deepEqual(await ask('/api/health', 'www.example.org'), [200, undefined]); for (const h of ['example.org', 'web.internal:8787', 'www.example.org.evil.example']) assert.equal((await ask('/jobs', h))[1], undefined)
  await s.stop()
})
