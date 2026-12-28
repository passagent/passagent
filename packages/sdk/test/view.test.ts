import assert from 'node:assert/strict'
import { test } from 'node:test'
import { concat, hashOf, hex, key, u16, u8, utf8, vec } from '../src/bytes.ts'
import { dueOf } from '../src/due.ts'
import { eventsOf } from '../src/events.ts'
import { NATIVE_MINT, REPLAY_VERIFIER, STATE_VERIFIER, TOKEN, TOKEN_2022, pda } from '../src/programs.ts'
import type { Address, Hex32, MintInfo, TemplateInfo } from '../src/types.ts'
import * as V from '../src/view.ts'
import { Chain, dice, who, write } from './view-kit.ts'

const SOL: MintInfo = { id: NATIVE_MINT, symbol: 'SOL', name: 'Solana', decimals: 9, program: 'native', listed: true, extensions: [], accepted: true, refusedBecause: null, canFreeze: false }
const sums = hashOf('sums.wasm'), exact = hashOf('exact.wasm'), engineId = hashOf('engine')
const template = (id: string, checkHash: Hex32, complete: boolean) => ({ id, version: 1, label: id, summary: '', rule: 'Rows add up to {total}', covers: '', notCovered: '', complete, checkHash, checkLen: 10, verifier: REPLAY_VERIFIER, fields: [], artifact: { description: '', accept: '', maxLen: 1 }, fuelLimit: '1', sourceUrl: null, samples: [] }) as TemplateInfo
const verifier = (id: Address, name: string) => ({ id, name, abi: 1, version: 1, label: name, summary: '', strength: '', finality: '', immutable: true, replay: { mode: 'chain', engineId: null } })
const registry = (): V.RegistryData => ({ version: 1, updatedAt: 1, verifiers: [verifier(STATE_VERIFIER, 'state'), verifier(REPLAY_VERIFIER, 'replay')], mints: [SOL], templates: [template('table.sums', sums, false), template('text.exact', exact, true)], jobTypes: [{ id: 'ledger.reconcile', version: 1, label: 'Ledger', summary: '', verifier: REPLAY_VERIFIER, templateId: 'table.sums', encoder: 'json-canonical-v1', fields: [], defaults: { deadlineSecs: 1, verdictTimeoutSecs: 1, fuelLimit: null } }] })

/** A world fed from the chain in memory, with a store of blobs beside it. */
function open(chain: Chain, pool: Partial<V.PoolPolicy> = {}) {
  const blobs = new Map<Hex32, Uint8Array>(), w = V.createWorld({ registry: registry(), clock: { now: () => chain.now, slot: () => chain.slot, msPerSlot: 200 }, pool: { listed: [], defaultPool: null, tokenPool: null, tokenPoolMinRunners: 2, engineId, ...pool }, blob: (h) => { const b = blobs.get(h); return b ? { len: b.length, bytes: b } : null }, rule: ({ params }) => (params?.total ? `Rows add up to ${params.total}` : null) })
  let at = 0
  const save = (x: string | Uint8Array) => { const b = typeof x === 'string' ? utf8(x) : x, h = hashOf(b); blobs.set(h, b); return h }
  /** Reads the transactions since the last call, and the accounts they wrote. */
  const sync = async (accounts = true) => {
    const fresh = chain.txs.slice(at); at = chain.txs.length
    for (const t of fresh) if (!t.failed) { const news = eventsOf(t.logs).map(({ type, data: { job, submission, ...data } }, n) => ({ id: `${t.slot}:${t.index}:${n}`, slot: t.slot, at: t.at, signature: t.signature, type, job: (job as Address) ?? null, submission: (submission as Address) ?? null, actor: t.signer, data })); news.forEach((e) => V.putEvent(w, e)); await V.settleIds(w, news) }
    if (accounts) for (const a of new Set(fresh.flatMap((t) => t.writable))) V.putAccount(w, a, chain.seen(a), chain.slot)
    w.slot = chain.slot
  }
  return { w, blobs, save, sync }
}
const lamports = (target: Address, at: bigint) => ({ target, owner: null, mode: 1, offset: 0, len: 8, op: 2, value: hex(new Uint8Array(new BigUint64Array([at]).buffer)) })
/** Section 7.1 of INTERFACE.md, asked of every job and submission. */
function nulls(w: V.World) {
  for (const id of w.jobs.keys()) {
    const j = V.jobView(w, id); if (!j) continue
    const paid = j.phase === 'paid', back = j.phase === 'returned', state = j.verifier.id === STATE_VERIFIER
    assert.equal(j.winner !== null, paid); assert.equal(j.signatures.paid !== null, paid); assert.equal(j.returnedAt !== null, back); assert.equal(j.signatures.returned !== null, back)
    if (back) assert.equal(j.signatures.closed, j.signatures.returned); else if (j.signatures.closed) assert.equal(j.chainState, 'closed')
    for (const x of [j.check.pool, j.check.fuelLimit, j.check.maxArtifactLen]) assert.equal(x === null, state)
    assert.equal(j.check.state !== null, state); assert.equal(j.meta.title !== null, j.meta.status === 'ok')
  }
  for (const id of w.subs.keys()) {
    const s = V.submissionView(w, id)!, shown = s.signatures.revealed !== null, judged = s.state === 'passed' || s.state === 'failed', is = (...l: string[]) => l.includes(s.state)
    if (is('committed', 'abandoned')) assert.equal(shown, false); if (is('revealed', 'passed', 'failed', 'unjudged')) assert.equal(shown, true)
    for (const x of [s.artifact, s.seed, s.revealedAt, s.verdictBy, s.forceExpireAt]) assert.equal(x !== null, shown)
    assert.equal(s.verdict !== null, judged); assert.equal(s.settledAt !== null, !is('committed', 'revealed', 'void')); assert.equal(s.signatures.settled !== null, s.settledAt !== null); assert.equal(s.payout !== null, s.state === 'passed')
    const a = s.attestation, replay = V.jobOf(w, s.job)?.account.verifier === REPLAY_VERIFIER
    if (judged) assert.equal(a !== null, replay); if (is('committed', 'abandoned')) assert.equal(a, null)
    if (a) { assert.equal(a.outcome !== null, a.state === 'final'); for (const x of [a.challenge, a.voteEndsAt, a.votes]) assert.equal(x !== null, a.challenge !== null); assert.ok(a.id && a.proposed.signature) }
    if (s.isHead) assert.ok(is('committed', 'revealed'))
  }
}

test('every step that is due works on the chain, and when none is due nothing works', async () => {
  const seen = new Set<string>(), phases = new Set<string>(), states = new Set<string>(); let empty = 0
  for (let day = 1; day <= 20; day++) {
    const d = dice(day), chain = new Chain(), { w, save, sync } = open(chain), agents = ['ann', 'ben', 'cid', 'dee'].map(who), pool = await chain.createPool({ engineId }), runners = await Promise.all([1, 2, 3, 4].map((n) => chain.bond(pool, who(`runner ${n}`), BigInt(n) * 1_000_000_000n))), jobs: Address[] = [], target = who('target')
    const attempt = async (f: () => unknown) => { try { await f(); return true } catch { return false } }, meta = save(JSON.stringify({ v: 1, title: 'Add it up', description: 'x', tags: ['csv'], jobType: { id: 'ledger.reconcile', version: 1 } })), params = save('{"total":"1840"}')
    chain.others.set(target, { owner: TOKEN, lamports: 5n, data: new Uint8Array(0) })
    for (let turn = 0; turn < 220; turn++) {
      const job = jobs.length ? d.pick(jobs) : null, subs = job ? V.subsOf(w, job) : [], at = job ? V.jobOf(w, job)!.account.headSeq : 0, sub = subs.length ? (d.below(3) ? subs[at] ?? d.pick(subs) : d.pick(subs)) : null, att = sub ? await pda.attestation(sub) : null, runner = d.pick(runners)
      const did = d.below(14)
      if (did === 0 || !job) { if (jobs.length < 7) jobs.push(await chain.createJob({ poster: d.pick(agents), deadline: 5000 + d.below(80_000), metaHash: d.below(3) ? meta : hashOf('nowhere'), ...(d.below(4) ? { pool, checkHash: d.pick([sums, exact, hashOf('own')]), paramsHash: params, timeout: 4800 } : { state: lamports(target, 10n) }) })) }
      else if (did <= 3) { let id: Address | null = null; await attempt(async () => { id = await chain.commit(job, d.pick(agents), `work ${turn}`) }); if (id && d.below(4)) { chain.pass(1); await attempt(() => chain.reveal(id!)) } }
      else if (did <= 6 && sub) await attempt(() => chain.reveal(sub))
      else if (did <= 8 && sub) await attempt(() => chain.propose(sub, runner, { status: d.below(3) ? 2 : 1, output: 'Rows add up' }))
      else if (did === 9 && att) await attempt(() => chain.challenge(att, runner, { status: d.below(2) ? 2 : 1, score: BigInt(d.below(3)) }))
      else if (did === 10 && att) await attempt(() => chain.vote(att, runner, d.pick([1, 2, 3] as const)))
      else if (did === 11) for (const v of [...chain.held].filter((x) => x[1].kind === 'vote')) await attempt(() => chain.settleVote(v[0]))
      else if (did === 12 && sub) { await attempt(() => chain.closeSubmission(sub)); if (att) await attempt(() => chain.closeAttestation(att)); if (!d.below(4)) await attempt(() => chain.closeJob(job)) }
      else chain.others.set(target, { owner: TOKEN, lamports: BigInt(d.below(3) * 6), data: new Uint8Array(0) })
      chain.pass(d.pick([1, 5, 30, 90, 400, 700, 2000, 4000]))
      await sync()
      const holds = async () => { w.holds.clear(); for (const [k, o] of await V.conditionsNow(chain.rpc, [...w.jobs.keys()].flatMap((id) => { const j = V.jobOf(w, id)?.account; return j?.verifier === STATE_VERIFIER ? [hex(j.checkData)] : [] }))) w.holds.set(k, o.pass) }
      await holds(); nulls(w)
      for (const id of w.jobs.keys()) phases.add(V.phaseOf(w, id)!)
      for (const id of w.subs.keys()) states.add(V.submissionView(w, id)!.state)
      if (!job || d.below(3)) continue
      const act = async (call: string, id: Address | null) => { if (call === 'refund') return chain.refund(job); const a = await pda.attestation(id!); return call === 'skip' ? chain.skip(id!) : call === 'judge' ? chain.judge(id!) : call === 'force_expire' ? chain.forceExpire(id!) : call === 'release' ? chain.release(a) : chain.resolve(a) }
      const due = V.duePlan(w, job)!, head = w.jobs.get(job)!.subs.get(V.jobOf(w, job)!.account.headSeq) ?? null
      if (due.plan.length) {
        for (const s of due.plan) { const end = await act(s.call, s.submission); seen.add(`${s.kind} ${s.ends}`); if (s.call === 'judge' && s.ends) assert.equal(end, s.ends) }
        await sync(); assert.deepEqual(V.duePlan(w, job)!.plan.map((s) => s.call), [], 'one round of steps is enough')
      } else {
        for (const call of ['refund', ...(head ? ['skip', 'judge', 'force_expire', 'release', 'resolve'] : [])]) {
          if (V.jobOf(w, job)!.live && V.jobOf(w, job)!.account.state === 0) assert.equal(await attempt(() => act(call, head)), false, `${call} works although nothing is due`)
        }
        if (V.jobOf(w, job)!.live && V.jobOf(w, job)!.account.state === 0) { empty++; assert.ok(due.waitingFor && due.next! >= chain.now) } else assert.equal(due.waitingFor, null)
      }
    }
    // An index that has only the history and the accounts of today says the same as the one that watched.
    const again = open(chain); await again.sync(false); for (const a of chain.held.keys()) V.putAccount(again.w, a, chain.seen(a), chain.slot); w.holds.forEach((v, k) => again.w.holds.set(k, v)); again.w.blob = w.blob
    const all = async (x: V.World) => ({ stats: V.statsOf(x), jobs: await V.listJobs(x, { limit: 200 }), details: [...x.jobs.keys()].sort().map((id) => V.jobDetail(x, id)), subs: [...x.subs.keys()].sort().map((id) => V.submissionDetail(x, id)), workers: V.listWorkers(x), runners: V.listRunners(x), events: V.listEvents(x, { limit: 200 }), disputes: V.listDisputes(x), accounts: agents.map((a) => V.accountView(x, a)) })
    assert.deepEqual(await all(again.w), await all(w))
  }
  for (const k of ['skip_abandoned abandoned', 'judge passed', 'judge failed', 'expire_verdict unjudged', 'resolve_dispute null', 'refund returned']) assert.ok(seen.has(k), `${k} never came up`)
  for (const p of ['open', 'checking', 'draining', 'returnable', 'paid', 'returned']) assert.ok(phases.has(p), `phase ${p} never came up`)
  for (const s of ['committed', 'revealed', 'passed', 'failed', 'abandoned', 'unjudged', 'void']) assert.ok(states.has(s), `state ${s} never came up`)
  assert.ok(empty > 50)
})

test('an account that is closed reads as it did before', async () => {
  const chain = new Chain(), { w, sync } = open(chain), pool = await chain.createPool({ engineId }), [r1] = await Promise.all([1, 2].map((n) => chain.bond(pool, who(`runner ${n}`), 1_000_000_000n)))
  const job = await chain.createJob({ pool, checkHash: exact }), late = await chain.commit(job, who('cid')); chain.pass(100); const bad = await chain.commit(job, who('ann')), good = await chain.commit(job, who('ben')), left = await chain.commit(job, who('dee')); chain.pass(2)
  chain.reveal(bad); chain.reveal(good); await chain.propose(bad, r1!, { status: 2, output: 'No' }); await chain.propose(good, r1!, { status: 1, output: 'Yes' }); chain.pass(700); chain.skip(late); await chain.judge(bad); await chain.judge(good); await sync()
  const strip = (x: any) => JSON.stringify(x, (k, v) => (k === 'chainState' || k === 'closed' ? undefined : v)), before = [strip(V.jobView(w, job)), ...[late, bad, good, left].map((s) => strip(V.submissionView(w, s)))]
  assert.equal(V.jobView(w, job)!.bonus, '0'); assert.equal(V.submissionView(w, left)!.state, 'void'); assert.equal(V.submissionView(w, bad)!.attestation!.outcome, 'unchallenged')
  for (const s of [late, bad, good, left]) chain.closeSubmission(s); for (const s of [bad, good]) { const a = await pda.attestation(s); chain.release(a); chain.closeAttestation(a) } chain.closeJob(job); await sync()
  assert.equal(w.jobs.get(job)!.live, null); assert.equal(V.jobView(w, job)!.chainState, 'closed')
  assert.deepEqual([strip(V.jobView(w, job)), ...[late, bad, good, left].map((s) => strip(V.submissionView(w, s)))], before)
  assert.equal(V.statsOf(w).jobsPaid, 1); assert.deepEqual(V.listWorkers(w).items.map((x) => [x.address, x.passed, x.failed, x.abandoned]).sort(), [[who('ann'), 0, 1, 0], [who('ben'), 1, 0, 0], [who('cid'), 0, 0, 1], [who('dee'), 0, 0, 0]].sort())
})

test('a later job at the same address starts with a clean sheet', async () => {
  const chain = new Chain(), { w, sync } = open(chain), pool = await chain.createPool({ engineId }), one = await chain.createJob({ pool, nonce: 9n, deadline: 600 }), old = await chain.commit(one, who('ann')); chain.pass(700); chain.skip(old); chain.refund(one); await sync()
  assert.equal(V.jobView(w, one)!.phase, 'returned'); assert.equal(V.jobView(w, one)!.bonus, '2000000')
  chain.closeSubmission(old); const two = await chain.createJob({ pool, nonce: 9n }); assert.equal(two, one); await sync()
  const d = V.jobDetail(w, two)!; assert.equal(d.job.phase, 'open'); assert.equal(d.job.returnedAt, null); assert.equal(d.submissions.length, 0); assert.equal(d.timeline.length, 1); assert.equal(d.job.bonus, '0')
  assert.equal(await chain.commit(two, who('ben')), old); await sync(); assert.equal(V.jobDetail(w, two)!.submissions[0]!.worker, who('ben')); assert.equal(V.submissionView(w, old)!.state, 'committed')
})

test('the sentence about waiting names the next moment', async () => {
  const chain = new Chain(Date.UTC(2026, 11, 28, 14, 0) / 1000), { w, sync } = open(chain), pool = await chain.createPool({ engineId }), [r1, r2] = await Promise.all([1, 2].map((n) => chain.bond(pool, who(`runner ${n}`), 1_000_000_000n))), job = await chain.createJob({ pool, deadline: 3600 }), say = async () => { await sync(); return V.jobDetail(w, job)!.waitingFor }
  assert.equal(await say(), 'Waiting for work to come in. If nobody passes, the reward can go back after 28 Dec, 15:00 UTC.')
  const s = await chain.commit(job, who('ann')); assert.match((await say())!, /^Waiting for the agent to show the work behind its hash\. It has until about 28 Dec, 14:01 UTC\.$/)
  chain.pass(10); chain.reveal(s); assert.match((await say())!, /^Waiting for a runner to run the check\. .* after 28 Dec, 15:40 UTC\.$/)
  const a = await chain.propose(s, r1!, { status: 1 }); assert.equal(await say(), 'A runner has answered. Anyone can object until 28 Dec, 14:10 UTC.')
  chain.challenge(a, r2!, { status: 2 }); assert.equal(await say(), 'Two runners gave different answers. The others can vote until 28 Dec, 15:00 UTC.'); assert.equal(V.listDisputes(w).items.length, 1)
  chain.pass(3600); await sync(); assert.deepEqual(V.jobDetail(w, job)!.due, [{ kind: 'resolve_dispute', target: s, text: 'The vote has ended. The result can be settled.' }]); assert.equal(V.jobDetail(w, job)!.waitingFor, null)
  // A record of an earlier submission at this address says nothing.
  const j = V.jobOf(w, job)!.account, sub = V.subOf(w, s)!.account, att = w.attestations.get(s)!.account
  assert.match(dueOf({ id: job, job: j, now: chain.now, slot: chain.slot, msPerSlot: 200, queue: [{ id: s, account: sub }], attestation: () => ({ ...att, submissionCommitSlot: 1n }), quorum: () => 1n }).waitingFor!, /^Waiting for a runner/)
})

test('a verifier that cannot be asked holds nobody up for ever', async () => {
  const chain = new Chain(), { w, sync } = open(chain), job = await chain.createJob({ verifier: who('verifier'), timeout: 600 }), s = await chain.commit(job, who('ann')), t = await chain.commit(job, who('ben')); chain.pass(1); chain.reveal(s); chain.reveal(t); await sync()
  const at = V.duePlan(w, job)!; assert.deepEqual(at.plan, []); assert.match(at.waitingFor!, /^This site cannot ask the verifier of this job\. The turn can move on from/)
  chain.pass(at.next! - chain.now - 1); await assert.rejects(async () => chain.forceExpire(s), /NotExpired/); assert.deepEqual(V.duePlan(w, job)!.plan, [])
  chain.pass(1); const { plan } = V.duePlan(w, job)!; assert.deepEqual(plan.map((x) => [x.kind, x.submission]), [['force_expire', s]]); assert.ok(V.submissionView(w, s)!.forceExpireAt! < chain.now); chain.forceExpire(s); await sync()
  // The next one in line has ten minutes at the head before anybody can move it on.
  assert.deepEqual(V.duePlan(w, job)!.plan, []); assert.equal(V.submissionView(w, t)!.forceExpireAt, chain.now + 600); chain.pass(600); assert.equal(V.duePlan(w, job)!.plan[0]!.submission, t); chain.forceExpire(t)
})

test('warnings, pools and mints', async () => {
  const chain = new Chain(), stranger = who('mint'), pool = await chain.createPool({ engineId }), other = await chain.createPool({ engineId: hashOf('other') })
  await chain.bond(pool, who('r'), 1_000_000_000n); await chain.bond(other, who('r'), 1_000_000_000n)
  const { w, sync, save } = open(chain), codes = async (o: Parameters<Chain['createJob']>[0]) => { const id = await chain.createJob(o); await sync(); return V.jobView(w, id)!.warnings.map((x) => x.code) }
  chain.others.set(who('rich'), { owner: TOKEN, lamports: 50n, data: new Uint8Array(0) })
  assert.deepEqual(await codes({ pool, checkHash: exact }), []); assert.deepEqual(await codes({ pool, checkHash: sums }), ['open_partial_check']); assert.deepEqual(await codes({ pool, checkHash: sums, onlyWorker: who('ann') }), [])
  assert.deepEqual(await codes({ pool, checkHash: hashOf('own'), reward: 600_000_000n }), ['custom_check', 'reward_exceeds_bond']); assert.deepEqual(await codes({ pool: other, checkHash: exact }), ['unknown_pool']); assert.deepEqual(await codes({ pool, checkHash: exact, timeout: 4799 }), ['timeout_too_short'])
  assert.deepEqual(await codes({ pool, checkHash: exact, mint: stranger }), ['mint_unlisted']); w.mints.set(stranger, V.mintInfo(stranger, { owner: TOKEN, data: write.mint(6, true) })!); assert.deepEqual(await codes({ pool, checkHash: exact, mint: stranger }), ['mint_unlisted', 'mint_can_freeze'])
  assert.deepEqual(await codes({ verifier: who('verifier') }), ['unknown_verifier'])
  const cond = lamports(who('rich'), 40n), state = await chain.createJob({ state: cond }); await sync(); for (const [k, o] of await V.conditionsNow(chain.rpc, [...w.jobs.values()].flatMap((j) => (j.live?.account.verifier === STATE_VERIFIER ? [hex(j.live.account.checkData)] : [])))) w.holds.set(k, o.pass)
  assert.deepEqual(V.jobView(w, state)!.warnings.map((x) => x.code), ['condition_already_true'])
  assert.equal(V.defaultPool(w), pool); assert.deepEqual(V.poolInfos(w).map((p) => [p.id, p.isDefault, p.runnerCount, p.label]), [[pool, true, 1, 'SOL pool']])
  w.pool.tokenPool = other; assert.equal(V.defaultPool(w), pool); await chain.bond(other, who('r2'), 1_000_000_000n); await sync(); assert.equal(V.defaultPool(w), other); assert.equal(V.poolInfos(w).length, 1); w.pool.defaultPool = pool; assert.equal(V.poolInfos(w).length, 2)
  assert.equal((await V.listJobs(w, { knownOnly: true })).items.some((j) => j.reward.mint.id === stranger || j.verifier.id === who('verifier')), false)
  // Metadata is believed only as far as it is what it says.
  const text = save(JSON.stringify({ v: 1, title: 'T'.repeat(200), description: 'Total', tags: ['csv', 'NOT OK', 'a', 'b', 'c', 'd', 'e'], jobType: { id: 'ledger.reconcile' }, template: { id: 'table.sums' }, inputs: [{ name: 'a.txt', hash: hashOf('hello'), len: 9, mime: 'text/plain' }, { name: 'evil', hash: 'x' }] })); save('hello')
  const m = await chain.createJob({ pool, checkHash: hashOf('own'), metaHash: text, paramsHash: save('{"total":"1840"}') }), broken = await chain.createJob({ pool, metaHash: save('no json') }); await sync()
  const j = V.jobView(w, m)!; assert.equal(j.meta.title!.length, 80); assert.deepEqual(j.meta.tags, ['csv', 'a', 'b', 'c', 'd']); assert.deepEqual(j.meta.inputs.map((i) => [i.name, i.len, i.preview]), [['a.txt', 5, 'hello']]); assert.equal(j.check.template!.known, false); assert.deepEqual(j.check.params, { total: '1840' }); assert.equal(j.check.ruleText, 'Rows add up to 1840'); assert.equal(j.jobType!.known, true)
  assert.equal(V.jobView(w, broken)!.meta.status, 'mismatch'); assert.equal(V.jobView(w, state)!.meta.status, 'missing'); assert.equal((await V.listJobs(w, { q: 'TTT csv' })).items.length, 1); assert.equal((await V.listJobs(w, { jobTypes: ['ledger.reconcile'] })).items.length, 1)
  assert.deepEqual([...V.blobsOf(w, m).keys()].sort(), [text, hashOf('own'), hashOf('{"total":"1840"}'), hashOf('hello')].sort())
})

test('mints by the rule of section 4.7', () => {
  const id = who('mint'), ext = (...l: [number, Uint8Array][]) => concat(write.mint(6, false), new Uint8Array(83), u8(1), ...l.flatMap(([t, b]) => [u16(t), u16(b.length), b])), named = concat(key(NATIVE_MINT), key(id), vec(utf8('Some\u202e  token')), vec(utf8('SOME')), vec(utf8('https://x')), new Uint8Array(4))
  const ok = V.mintInfo(id, { owner: TOKEN_2022, data: ext([18, new Uint8Array(64)], [19, named]) })!; assert.deepEqual([ok.accepted, ok.symbol, ok.name, ok.program, ok.listed, ok.extensions], [true, 'SOME', 'Some token', 'token-2022', false, ['MetadataPointer', 'TokenMetadata']])
  for (const [t, name] of [[1, 'TransferFeeConfig'], [9, 'NonTransferable'], [12, 'PermanentDelegate'], [14, 'TransferHook'], [26, 'Pausable'], [6, 'DefaultAccountState'], [4, 'ConfidentialTransferMint'], [99, 'Extension 99']] as const) { const m = V.mintInfo(id, { owner: TOKEN_2022, data: ext([t, new Uint8Array(8)]) })!; assert.equal(m.accepted, false); assert.ok(m.refusedBecause); assert.deepEqual(m.extensions, [name]) }
  const plain = V.mintInfo(id, { owner: TOKEN, data: write.mint(9, true) })!; assert.deepEqual([plain.accepted, plain.canFreeze, plain.decimals, plain.program], [true, true, 9, 'token'])
  assert.equal(V.mintInfo(id, { owner: TOKEN, data: write.tokens(id, id, 5n) }), null); assert.equal(V.mintInfo(id, { owner: who('x'), data: write.mint(9, true) }), null); assert.equal(V.mintInfo(id, null), null); assert.equal(V.mintInfo(NATIVE_MINT, null)!.symbol, 'SOL')
})

test('what an address can take back', async () => {
  const chain = new Chain(), { w, sync } = open(chain), pool = await chain.createPool({ engineId }), run = await Promise.all([1, 2, 3].map((n) => chain.bond(pool, who(`runner ${n}`), 1_000_000_000n))), kinds = async (a: Address) => { await sync(); return V.claimablesOf(w, a).map((c) => [c.kind, c.action, c.target, c.amount?.amount ?? null]) }
  const job = await chain.createJob({ poster: who('poster'), pool }), s = await chain.commit(job, who('ann')), left = await chain.commit(job, who('ben')); chain.pass(3); chain.reveal(s); const a = await chain.propose(s, run[0]!, { status: 1 })
  assert.deepEqual(await kinds(who('ann')), []); chain.challenge(a, run[1]!, { status: 2 }); const vote = await chain.vote(a, run[2]!, 1); chain.pass(3700); assert.deepEqual(await kinds(who('ann')), [['advance', 'advanceJob', job, '100000000']])
  chain.resolve(a); await chain.judge(s); assert.deepEqual(await kinds(who('ann')), [['close_submission', 'closeSubmission', s, '1000000']]); assert.deepEqual(await kinds(who('ben')), [['close_submission', 'closeSubmission', left, '3000000']]); assert.deepEqual(await kinds(who('poster')), [['close_job', 'closeJob', job, '1000000']])
  assert.deepEqual(await kinds(who('runner 3')), [['claim_vote_share', 'claimVoteShare', s, '125000000']]); chain.settleVote(vote); chain.unbond(run[2]!, 100n); assert.deepEqual(await kinds(who('runner 3')), []); chain.pass(86_400); assert.deepEqual(await kinds(who('runner 3')), [['withdraw_bond', 'withdrawBond', pool, '100']])
  const back = await chain.createJob({ pool, deadline: 600 }); chain.pass(601); assert.ok((await kinds(who('poster'))).some((k) => k[0] === 'refund_job' && k[2] === back && k[3] === '100000000'))
})

test('lists in pages', async () => {
  const chain = new Chain(), { w, sync } = open(chain), pool = await chain.createPool({ engineId }), ids: Address[] = []
  for (let i = 0; i < 7; i++) { ids.push(await chain.createJob({ pool, reward: BigInt(i % 3) * 1_000n + 1n, deadline: 5000 - i })); chain.pass(1) } await sync()
  const read = async (q: object) => { const out: Address[] = []; let cursor: string | undefined; do { const p = await V.listJobs(w, { ...q, limit: 3, ...(cursor ? { cursor } : {}) }); out.push(...p.items.map((j) => j.id)); cursor = p.next ?? undefined; assert.deepEqual(p.counts, { open: 7 }) } while (cursor); return out }
  assert.deepEqual(await read({}), ids.toReversed()); assert.equal((await read({ sort: 'reward' }))[0], ids[5]); assert.equal(new Set(await read({ sort: 'deadline' })).size, 7); assert.deepEqual(await read({ phases: ['paid'] }), [])
  await assert.rejects(V.listJobs(w, { cursor: 'nothing' }), V.BadQuery); await assert.rejects(V.listJobs(w, { sort: 'best' }), V.BadQuery)
  const e = V.listEvents(w, { limit: 2, job: ids[3]! }); assert.equal(e.items.length, 1); const page = V.listEvents(w, { limit: 2 }); assert.ok(page.next); assert.deepEqual(V.eventsAfter(w, page.items[1]!.id, {}, 10).map((x) => x.id), [page.items[0]!.id])
})
