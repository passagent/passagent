import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { concat, hashOf, key, u32, u64, u8 } from '../../packages/sdk/src/bytes.ts'
import { commitment, digestOf, inputHash, seedOf } from '../../packages/sdk/src/hash.ts'
import { packReplayCheck, readConfig } from '../../packages/sdk/src/layout.ts'
import { address } from '@solana/kit'
import { NATIVE_MINT, SIZE, SYSTEM } from '../../packages/sdk/src/programs.ts'
import { unbase58 } from '../../packages/sdk/src/bytes.ts'
import { CORE, REPLAY_VERIFIER, SOL, STATE_VERIFIER, STUB, World, bytes, ix, pda, slotHash, someone, type Post, type Sub } from './world.ts'

const eq: typeof assert.deepEqual = assert.deepEqual, w = await World.open()
const JOB = w.rent(SIZE.job), SUB = w.rent(SIZE.submission)
/** check_data of the stub: what it does, and whom it names. */
const stub = (does: number, payee?: string) => concat(u8(does), payee ? key(payee) : new Uint8Array())
after(() => { if (process.env.CU) console.log(Object.fromEntries([...w.cu].map(([k, v]) => [k, `${Math.min(...v)} to ${Math.max(...v)}`]))) })

test('initialize: once, and only by whoever can change the program', async () => {
  const x = new World(), args = { payer: x.admin, serviceDest: x.service, serviceBps: 100, authority: x.admin }
  eq(x.no([await ix.initialize({ ...args, payer: x.rich() })]), 'Unauthorized')
  eq(x.no([await ix.initialize({ ...args, serviceBps: 501 })]), 'InvalidAmount')
  await x.ok([await ix.initialize({ ...args, serviceBps: 500 })], 'initialize')
  eq(x.configOf(await pda.config()), { version: 1, bump: x.configOf(await pda.config()).bump, authority: x.admin, serviceBps: 500, serviceDest: x.service, closedAt: null })
  assert.notEqual(x.no([await ix.initialize(args)]), 'it went through')
})
test('set_config: the authority alone, and it can give itself up', async () => {
  const x = await World.open(), dest = x.rich(), next = x.rich(), id = await pda.config()
  eq(x.no([await ix.setConfig({ authority: x.rich(), serviceBps: 1 })]), 'Unauthorized')
  eq(x.no([await ix.setConfig({ authority: x.admin, serviceBps: 501 })]), 'InvalidAmount')
  const unsigned = await ix.setConfig({ authority: x.admin, serviceDest: dest }); unsigned.accounts[2] = { address: dest, signer: false, writable: false }
  assert.notEqual(x.no([unsigned]), 'it went through')
  await x.ok([await ix.setConfig({ authority: x.admin, serviceBps: 0, serviceDest: dest, newAuthority: next })])
  eq([x.configOf(id).serviceBps, x.configOf(id).serviceDest, x.configOf(id).authority], [0, dest, next])
  eq(x.no([await ix.setConfig({ authority: x.admin, serviceBps: 1 })]), 'Unauthorized')
  await x.ok([await ix.setConfig({ authority: next, newAuthority: null })])
  eq(x.configOf(id).authority, null)
  eq(x.no([await ix.setConfig({ authority: next, serviceBps: 1 })]), 'Unauthorized')
})

test('create_job: locks exactly what was said, and keeps every field', async () => {
  const poster = w.rich(), before = w.sol(poster), only = someone(), parent = someone()
  const j = await w.post({ poster, onlyWorker: only, parent, checkData: bytes(128) }), a = w.job(j.id)
  eq(w.sol(j.id), JOB + 5n * SOL + SOL / 20n + 1_000_000n)
  eq(w.sol(poster), before - w.sol(j.id) - 5000n)
  eq([a.poster, a.nonce, a.verifier, a.rewardMint, a.reward, a.serviceAmount, a.verifyPay, a.commitDeposit, a.deadline, a.verdictTimeoutSecs, a.maxArtifactLen, a.checkHash, a.paramsHash, a.metaHash, a.parent, a.onlyWorker], [poster, j.nonce, STUB, NATIVE_MINT, j.reward, SOL / 20n, j.verifyPay, j.commitDeposit, j.deadline, 7200, 1000, j.checkHash, j.paramsHash, j.metaHash, parent, only])
  eq(a.checkData, j.checkData)
})
test('create_job: every bound', async () => {
  const no = async (o: Partial<Post>) => w.no([await ix.createJob(w.draft({ poster: w.rich(), ...o }))])
  eq(await no({ reward: 0n }), 'InvalidAmount')
  eq(await no({ reward: 2n ** 64n - 1n }), 'InvalidAmount')
  eq(await no({ deadline: w.now + 599 }), 'InvalidDeadline')
  eq(await no({ deadline: w.now + 7_776_001 }), 'InvalidDeadline')
  eq(await no({ deadline: -(2 ** 62) }), 'InvalidDeadline')
  eq(await no({ verdictTimeoutSecs: 599 }), 'InvalidTimeout')
  eq(await no({ verdictTimeoutSecs: 604_801 }), 'InvalidTimeout')
  eq(await no({ commitDeposit: 999_999n, verifyPay: 0n }), 'DepositTooSmall')
  eq(await no({ commitDeposit: 2_000_000n, verifyPay: 2_000_001n }), 'DepositTooSmall')
  eq(await no({ checkData: bytes(129) }), 'CheckDataTooLong')
  await w.post({ deadline: w.now + 600, verdictTimeoutSecs: 600, commitDeposit: 1_000_000n }); await w.post({ deadline: w.now + 7_776_000, verdictTimeoutSecs: 604_800 })
})
test('create_job: a program that somebody else can change may not judge', async () => {
  const x = await World.open(), elf = x.data(await pda.programData(STUB))!.slice(45), stubBy = (a: string | null) => x.program(STUB, elf, a), other = x.rich(), draft = async (o: Partial<Post> = {}) => ix.createJob(x.draft({ poster: x.rich(), ...o }))
  stubBy(other); eq(x.no([await draft()]), 'VerifierNotImmutable', 'a stranger can change it')
  // the stranger shows the data account of another program that is theirs, in the place of ours
  const theirs = await x.another(elf, other); const i = await draft(); i.accounts[5] = { address: await pda.programData(theirs), signer: false, writable: false }; eq(x.no([i]), 'VerifierNotImmutable')
  const plain = someone(); x.put(plain, SYSTEM, concat(u32(3), u64(0), u8(1), key(other))); const k = await draft(); k.accounts[5] = { address: plain, signer: false, writable: false }; eq(x.no([k]), 'VerifierNotImmutable')
  // the one key that can change the escrow itself may hold it
  stubBy(x.admin); const j = await x.post(), s = await x.hand(j.id); await x.ok([await x.judgeIx(s)]); eq(x.job(j.id).state, 1)
  // once nobody can change the escrow, only verifiers nobody can change are left
  x.program(CORE, x.data(await pda.programData(CORE))!.slice(45), null); eq(x.no([await draft()]), 'VerifierNotImmutable'); stubBy(null); await x.post()
})
test('create_job: only a program may judge', async () => {
  const no = async (o: Partial<Post>) => w.no([await ix.createJob(w.draft({ poster: w.rich(), ...o }))])
  eq(await no({ verifier: w.rich() }), 'VerifierNotProgram')
  eq(await no({ verifier: '11111111111111111111111111111111' }), 'VerifierNotProgram')
  const d = await ix.createJob(w.draft({ poster: w.rich(), verifier: CORE })); d.accounts[4] = { address: await pda.programData(STUB), signer: false, writable: false }
  eq(w.no([d]), 'VerifierNotProgram', 'program data of another program')
  // an account that only looks like a program
  const fake = someone(), data = await pda.programData(fake); w.put(fake, STUB, concat(new Uint8Array([2, 0, 0, 0]), key(data)))
  eq(await no({ verifier: fake }), 'VerifierNotProgram')
})

test('commit: open, in time, allowed, one place each', async () => {
  const j = await w.post(), worker = w.rich(), before = w.sol(worker), s = await w.commit(j.id, { worker })
  eq([w.sol(s.id), w.sol(worker), w.job(j.id).commitCount, w.sub(s.id).state, w.sub(s.id).commitSlot], [SUB + 2_000_000n, before - SUB - 2_000_000n - 5000n, 1, 0, w.slot])
  assert.notEqual(w.no([await ix.commit({ worker: w.rich(), job: j.id, seq: 0, commitment: hashOf('x') })]), 'it went through')
  const only = w.rich(), k = await w.post({ onlyWorker: only })
  eq(w.no([await ix.commit({ worker: w.rich(), job: k.id, seq: 0, commitment: hashOf('x') })]), 'WorkerNotAllowed')
  await w.commit(k.id, { worker: only })
  const t = await World.open(), late = await t.post({ deadline: t.now + 600 }); t.wait(600)
  const last = await t.commit(late.id); t.wait(1)
  eq(t.no([await ix.commit({ worker: t.rich(), job: late.id, seq: 1, commitment: hashOf('x') })]), 'DeadlinePassed')
  await t.ok([t.revealIx(last)]) // what was locked in before the deadline can still be shown
})
test('reveal: the window, the size, the commitment, the seed', async () => {
  const j = await w.post(), s = await w.commit(j.id)
  eq(w.no([w.revealIx(s)]), 'RevealTooEarly')
  w.wait(1)
  for (const [change, error] of [[{ salt: bytes(32) }, 'CommitmentMismatch'], [{ artifactHash: hashOf('other') }, 'CommitmentMismatch'], [{ artifactLen: 21 }, 'CommitmentMismatch'], [{ artifactLen: 1001 }, 'ArtifactTooLarge']] as const) eq(w.no([w.revealIx({ ...s, ...change })]), error)
  assert.notEqual(w.no([w.revealIx({ ...s, worker: w.rich() })]), 'it went through')
  const other = await w.post(); eq(w.no([w.revealIx({ ...s, job: other.id })]), 'SubmissionMismatch')
  await w.ok([w.revealIx(s)]); const a = w.sub(s.id)
  eq([a.state, a.artifactHash, a.artifactLen, a.revealedAt], [1, s.artifactHash, s.artifactLen, w.now])
  eq(a.seed, seedOf(unbase58(slotHash(a.commitSlot)), s.id))
  eq(w.no([w.revealIx(s)]), 'NotCommitted')
  const late = await w.commit(j.id), edge = await w.commit(j.id); w.wait(160, 400n)
  await w.ok([w.revealIx(edge)]); w.wait(1, 1n); eq(w.no([w.revealIx(late)]), 'RevealWindowClosed')
})
test('reveal: skipped slots do not matter, a missing hash stops it', async () => {
  const x = await World.open(), j = await x.post(), s = await x.commit(j.id), own = x.slot; x.wait(1, 9n)
  const all = x.svm.getSlotHashes().map((h) => ({ slot: h.slot, hash: h.hash }))
  x.svm.setSlotHashes(all.filter((h) => h.slot !== own) as never)
  eq(x.no([x.revealIx(s)]), 'SeedUnavailable')
  x.svm.setSlotHashes(all.filter((h) => h.slot % 3n !== 0n || h.slot === own) as never)
  await x.ok([x.revealIx(s)]); eq(x.sub(s.id).seed, seedOf(unbase58(slotHash(own)), s.id))
})

test('judge, pass: everyone gets what was promised and the job is empty', async () => {
  const runner = w.rich(), j = await w.post({ checkData: stub(0, runner) }), s = await w.hand(j.id), at = [s.worker, w.service, runner, j.poster].map((a) => w.sol(a))
  eq(w.no([await w.judgeIx(s, { payee: w.rich() })]), 'PayeeMismatch')
  const r = await w.ok([await w.judgeIx(s, { payee: runner })], 'judge'), a = w.job(j.id), b = w.sub(s.id)
  eq([s.worker, w.service, runner, j.poster].map((x, i) => w.sol(x) - at[i]!), [5n * SOL + 2_000_000n, SOL / 20n, 1_000_000n, 0n])
  eq([w.sol(j.id), w.sol(s.id)], [JOB, SUB])
  const digest = digestOf(j.checkHash, inputHash(j.paramsHash, s.artifactHash, b.seed), { status: 1, reason: 0, score: 7n, units: 9n, outputHash: hashOf('stub') })
  eq([a.state, a.winner, a.winnerDigest, a.paidAt, b.state, b.digest, b.payee, b.deposit], [1, s.id, digest, w.now, 2, digest, runner, 0n])
  eq(r.events.map((e) => e.type), ['submission.passed', 'job.paid'])
  eq(w.no([await w.judgeIx(s, { payee: runner })]), 'JobNotOpen')
  eq(w.no([await ix.commit({ worker: w.rich(), job: j.id, seq: 1, commitment: hashOf('x') })]), 'JobNotOpen')
  eq(w.no([await ix.refund({ caller: w.rich(), job: j.id, poster: j.poster, coin: null })]), 'JobNotOpen')
})
test('judge, fail: the deposit pays the runner, the rest is a bonus for whoever passes', async () => {
  const runner = w.rich(), j = await w.post({ checkData: stub(1, runner) }), s = await w.hand(j.id), next = await w.hand(j.id), at = w.sol(runner)
  await w.ok([await w.judgeIx(s, { payee: runner })], 'judge')
  eq([w.sol(runner) - at, w.job(j.id).bonus, w.job(j.id).headSeq, w.sub(s.id).state, w.sub(s.id).reason, w.sol(s.id)], [1_000_000n, 1_000_000n, 1, 3, 1, SUB])
  eq(w.no([await w.judgeIx(s, { payee: runner })]), 'NotRevealed')
  const had = w.sol(next.worker); await w.ok([await w.judgeIx(next, { payee: runner, witness: stub(0, runner) })])
  eq(w.sol(next.worker) - had, 5n * SOL + 1_000_000n + 2_000_000n); eq([w.sol(j.id), w.job(j.id).bonus], [JOB, 0n])
})
test('judge: a verdict that names nobody leaves the pay where it belongs', async () => {
  const j = await w.post({ checkData: stub(1) }), s = await w.hand(j.id), t = await w.hand(j.id)
  await w.ok([await w.judgeIx(s)]); eq(w.job(j.id).bonus, 2_000_000n)
  await w.ok([await w.judgeIx(t, { witness: stub(0) })]); eq(w.sol(j.id), JOB + 1_000_000n)
  const had = w.sol(j.poster); await w.ok([await ix.closeJob({ caller: j.poster, poster: j.poster, job: j.id })], 'close_job'); eq(w.sol(j.poster) - had, JOB + 1_000_000n - 5000n)
})
test('judge: a side payment that cannot arrive is left out and never blocks the worker', async () => {
  const empty = someone(), j = await w.post({ checkData: stub(0, empty), verifyPay: 100n }), s = await w.hand(j.id)
  await w.ok([await w.judgeIx(s, { payee: empty })]); eq([w.sol(empty), w.sol(j.id), w.sub(s.id).payee, w.job(j.id).state], [0n, JOB + 100n, null, 1])
  const program = await w.post({ checkData: stub(1, STUB) }), f = await w.hand(program.id)
  assert.notEqual(w.no([await w.judgeIx(f, { payee: w.rich() })]), 'it went through')
  await w.ok([await w.judgeIx(f, { payee: STUB })]); eq(w.job(program.id).bonus, 2_000_000n, 'a program cannot be paid')
  const x = await World.open(1), tiny = await x.post({ reward: 10_000n }), h = await x.hand(tiny.id), poor = someone()
  x.svm.airdrop(poor as never, (10n * SOL) as never); await x.ok([await ix.setConfig({ authority: x.admin, serviceDest: poor })])
  await x.ok([{ programId: '11111111111111111111111111111111', data: concat(new Uint8Array([2, 0, 0, 0]), u64(10n * SOL - 0n)), accounts: [{ address: poor, signer: true, writable: true }, { address: x.admin, signer: false, writable: true }] }], undefined, x.rich())
  eq(x.sol(poor), 0n); await x.ok([await x.judgeIx(h, { serviceDest: poor })]); eq([x.sol(poor), x.sol(tiny.id)], [0n, JOB + 1n + 1_000_000n])
})
test('judge: accounts that are not the right ones', async () => {
  const j = await w.post(), s = await w.hand(j.id), later = await w.hand(j.id), hidden = await w.commit(j.id)
  eq(w.no([await w.judgeIx(later)]), 'NotHead'); eq(w.no([await w.judgeIx(hidden)]), 'NotRevealed')
  eq(w.no([await w.judgeIx(s, { serviceDest: w.rich() })]), 'ConstraintAddress')
  eq(w.no([await w.judgeIx(s, { verifier: STATE_VERIFIER })]), 'VerifierMismatch')
  eq(w.no([await w.judgeIx(s, { worker: w.rich() })]), 'SubmissionMismatch')
  const other = await w.post(); eq(w.no([await w.judgeIx({ ...s, job: other.id })]), 'SubmissionMismatch')
  const flat = await w.judgeIx(s); flat.accounts[6]!.writable = false; eq(w.no([flat]), 'ConstraintMut')
  const p = await w.judgeIx(s); p.accounts[7] = { address: w.rich(), signer: false, writable: false }; eq(w.no([p]), 'ConstraintMut')
})
test('judge: answers that are not answers change nothing', async () => {
  const j = await w.post(), s = await w.hand(j.id), skip = [CORE, w.rich()]
  for (const [does, error] of [[3, 'BadVerdict'], [4, 'BadVerdict'], [5, 'BadVerdict'], [6, 'VerifierMismatch'], [7, 'RequireViolated']] as const) eq(w.no([await w.judgeIx(s, { witness: stub(does) })]), error, String(does))
  assert.match(w.no([await w.judgeIx(s, { witness: stub(8) })]), /exceeded|budget|failed to complete/i)
  eq(w.no([await w.judgeIx(s, { witness: stub(9), remaining: skip })]), 'Cross-program invocation reentrancy not allowed for this instruction')
  eq([w.job(j.id).state, w.sub(s.id).state, w.sol(j.id)], [0, 1, JOB + 5n * SOL + SOL / 20n + 1_000_000n])
})
test('judge: another program cannot answer for the verifier', async () => {
  const j = await w.post(), s = await w.hand(j.id), coin = w.mint()
  eq(w.no([await w.judgeIx(s, { witness: stub(10), remaining: [coin.program, coin.mint] })]), 'VerifierMismatch'); eq(w.job(j.id).state, 0)
})

test('judge, pending: waits, then gives the deposit back and moves on', async () => {
  const j = await w.post({ checkData: stub(2), verdictTimeoutSecs: 600 }), s = await w.hand(j.id), t = await w.hand(j.id)
  eq(w.no([await w.judgeIx(s)]), 'VerdictPending'); w.wait(599); eq(w.no([await w.judgeIx(s)]), 'VerdictPending'); w.wait(2)
  await w.ok([await w.judgeIx(s)]); eq([w.sub(s.id).state, w.sub(s.id).deposit, w.job(j.id).headSeq, w.job(j.id).headSince], [5, 2_000_000n, 1, w.now])
  const had = w.sol(s.worker); await w.ok([ix.closeSubmission({ caller: w.rich(), submission: s.id, worker: s.worker, job: j.id })], 'close_submission'); eq(w.sol(s.worker) - had, SUB + 2_000_000n)
  await w.ok([await w.judgeIx(t, { witness: stub(0) })]) // an answer after the timeout still counts
  eq(w.job(j.id).state, 1)
})

test('skip: only a head whose window has closed', async () => {
  const j = await w.post(), s = await w.commit(j.id), t = await w.commit(j.id), no = (x: Sub) => w.no([ix.skip({ caller: w.admin, job: j.id, submission: x.id })])
  w.wait(160, 400n); eq(no(s), 'NotAbandoned'); w.wait(1, 1n); eq(no(t), 'NotHead')
  await w.ok([ix.skip({ caller: w.admin, job: j.id, submission: s.id })], 'skip'); eq([w.sub(s.id).state, w.sub(s.id).deposit, w.job(j.id).bonus, w.job(j.id).headSeq, w.sol(s.id)], [4, 0n, 2_000_000n, 1, SUB])
  eq(no(s), 'NotCommitted'); await w.ok([ix.skip({ caller: w.admin, job: j.id, submission: t.id })])
  const k = await w.post(), r = await w.hand(k.id); w.wait(200, 500n); eq(w.no([ix.skip({ caller: w.admin, job: k.id, submission: r.id })]), 'NotCommitted')
})
test('force_expire: twice the timeout, and ten minutes at the head', async () => {
  const j = await w.post({ verdictTimeoutSecs: 600 }), s = await w.hand(j.id), t = await w.hand(j.id), go = (x: Sub) => [ix.forceExpire({ caller: w.admin, job: j.id, submission: x.id })]
  w.wait(1199); eq(w.no(go(s)), 'NotExpired'); w.wait(3); eq(w.no(go(t)), 'NotHead'); await w.ok(go(s), 'force_expire')
  eq([w.sub(s.id).state, w.sub(s.id).deposit], [5, 2_000_000n]); eq(w.no(go(t)), 'NotExpired'); w.wait(599); eq(w.no(go(t)), 'NotExpired'); w.wait(1); await w.ok(go(t))
  const c = await w.commit(j.id); eq(w.no(go(c)), 'NotRevealed')
})
test('refund: after the deadline, with an empty queue, to the poster and nobody else', async () => {
  const x = await World.open(), j = await x.post({ deadline: x.now + 600, checkData: stub(1) }), s = await x.hand(j.id), caller = x.rich(), go = async (poster = j.poster) => [await ix.refund({ caller, job: j.id, poster, coin: null })]
  eq(x.no(await go()), 'DeadlineNotReached'); x.wait(600); eq(x.no(await go()), 'LiveSubmissions')
  await x.ok([await x.judgeIx(s)]); eq(x.no(await go(x.rich())), 'ConstraintAddress')
  const had = x.sol(j.poster), r = await x.ok(await go(), 'refund'); eq(x.sol(j.poster) - had, JOB + 5n * SOL + SOL / 20n + 1_000_000n + 2_000_000n); eq([x.data(j.id), r.events[0]!.type, r.events[0]!.data.bonus], [null, 'job.returned', '2000000'])
})
test('close_job and close_submission: only what is finished', async () => {
  const j = await w.post(), s = await w.hand(j.id), close = (x: Sub, worker = x.worker) => [ix.closeSubmission({ caller: w.admin, submission: x.id, worker, job: j.id })], open = await w.hand(j.id), hidden = await w.commit(j.id)
  eq(w.no([await ix.closeJob({ caller: j.poster, poster: j.poster, job: j.id })]), 'NotTerminal'); eq(w.no(close(s)), 'NotTerminal'); eq(w.no(close(hidden)), 'NotTerminal')
  await w.ok([await w.judgeIx(s)]); eq(w.no([await ix.closeJob({ caller: w.rich(), poster: j.poster, job: j.id })]), 'Unauthorized')
  assert.notEqual(w.no(close(s, w.rich())), 'it went through')
  // the job is paid: whoever was still waiting gets everything back
  for (const x of [open, hidden]) { const had = w.sol(x.worker); await w.ok(close(x)); eq(w.sol(x.worker) - had, SUB + 2_000_000n) }
  await w.ok([await ix.closeJob({ caller: j.poster, poster: j.poster, job: j.id })]); await w.ok(close(s)); eq([w.data(j.id), w.data(s.id)], [null, null])
})
test('a later job at the same address does not take over old submissions', async () => {
  const x = await World.open(), j = await x.post({ nonce: 77n, onlyWorker: null }), s = await x.hand(j.id), left = await x.hand(j.id)
  await x.ok([await x.judgeIx(s)]); await x.ok([await ix.closeJob({ caller: j.poster, poster: j.poster, job: j.id })])
  await x.ok([await ix.createJob({ ...x.draft({ poster: j.poster }), nonce: 77n })]); eq(x.job(j.id).commitCount, 0)
  eq(x.no([await x.judgeIx(left)]), 'SubmissionMismatch')
  // its first two places are taken until somebody clears them, which anyone can, and the workers get their money
  assert.notEqual(x.no([await ix.commit({ worker: x.rich(), job: j.id, seq: 0, commitment: hashOf('x') })]), 'it went through')
  for (const o of [s, left]) await x.ok([ix.closeSubmission({ caller: x.admin, submission: o.id, worker: o.worker, job: j.id })])
  await x.hand(j.id)
})
test('the wire: what the programs hash is what the SDK hashes', () => {
  const c = { job: someone(), worker: someone(), artifactHash: hashOf('a'), artifactLen: 1, salt: new Uint8Array(32) }
  assert.equal(commitment(c).length, 64); assert.equal(packReplayCheck({ pool: someone(), fuelLimit: 1n }).length, 45); assert.ok(REPLAY_VERIFIER)
})

test('set_closed: whoever can change the program stops new jobs, and nothing else', async () => {
  const x = await World.open(), j = await x.post(), s = await x.hand(j.id), stop = async (authority: string, closed: boolean) => [await ix.setClosed({ authority: address(authority), closed })], config = async () => readConfig(x.data(await pda.config())!)
  const boss = x.rich(); await x.ok([await ix.setConfig({ authority: x.admin, newAuthority: boss })])
  eq(x.no(await stop(boss, true)), 'Unauthorized', 'whoever sets the service share cannot'); eq(x.no(await stop(j.poster, true)), 'Unauthorized'); eq((await config()).closedAt, null)
  await x.ok(await stop(x.admin, true), 'set_closed'); const since = x.now; eq((await config()).closedAt, since); x.wait(100); await x.ok(await stop(x.admin, true)); eq((await config()).closedAt, since, 'a second call changes nothing')
  eq(x.no([await ix.createJob(x.draft({ poster: x.rich() }))]), 'Closed')
  // what is open goes on: more work comes in, and work that passes is paid
  await x.hand(j.id); const had = x.sol(s.worker); await x.ok([await x.judgeIx(s)]); eq([x.job(j.id).state, x.sol(s.worker) - had], [1, j.reward + 2_000_000n])
  await x.ok(await stop(x.admin, false)); eq((await config()).closedAt, null); await x.post()
  // nobody can stop a program that nobody can change
  x.program(CORE, x.data(await pda.programData(CORE))!.slice(45), null); eq(x.no(await stop(x.admin, true)), 'Unauthorized'); await x.post()
})
test('close_job: once new jobs are stopped anyone can send the poster their deposit', async () => {
  const x = await World.open(), j = await x.post(), s = await x.hand(j.id), caller = x.rich(), go = async (poster: string = j.poster) => [await ix.closeJob({ caller, poster: address(poster), job: j.id })]
  await x.ok([await x.judgeIx(s)]); eq(x.no(await go()), 'Unauthorized'); await x.ok([await ix.setClosed({ authority: x.admin, closed: true })]); eq(x.no(await go(caller)), 'ConstraintAddress', 'and to nobody else')
  const had = x.sol(j.poster), mine = x.sol(caller), left = x.sol(j.id); await x.ok(await go()); eq([x.sol(j.poster) - had, mine - x.sol(caller), x.data(j.id)], [left, 5000n, null])
})
