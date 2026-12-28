import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { concat, hashOf, u8 } from '../../packages/sdk/src/bytes.ts'
import { packReplayCheck } from '../../packages/sdk/src/layout.ts'
import { SIZE } from '../../packages/sdk/src/programs.ts'
import { ATT, SOL, STUB, TOKEN_2022, World, ix, pda, someone, type Sub } from './world.ts'

const eq: typeof assert.deepEqual = assert.deepEqual, LOCK = SOL / 10n
type P = Awaited<ReturnType<World['pool']>>; type R = Awaited<ReturnType<World['runner']>>
let cu: World['cu'][] = []
after(() => { if (process.env.CU) { const all = new Map<string, number[]>(); for (const m of cu) for (const [k, v] of m) all.set(k, [...(all.get(k) ?? []), ...v]); console.log(Object.fromEntries([...all].map(([k, v]) => [k, `${Math.min(...v)} to ${Math.max(...v)}`]))) } })
async function open() { const w = await World.open(); cu.push(w.cu); return w }
const say = (w: World, name: 'propose' | 'challenge', p: P, r: R, s: Sub, v = {}) => ix[name]({ authority: r.authority, job: s.job, submission: s.id, pool: p.id, ...w.claim(s, v) })
const voteIx = (p: P, r: R, s: Sub, side: number, round = 0) => ix.vote({ authority: r.authority, pool: p.id, submission: s.id, round, side })
const resolveIx = (w: World, p: P, s: Sub, a: R, b: R) => ix.resolve({ caller: w.admin, pool: p.id, submission: s.id, proposer: a.id, challenger: b.id, coin: p.coin })
const settleIx = (w: World, p: P, s: Sub, v: R, winner: R, round = 0) => ix.settleVote({ caller: w.admin, pool: p.id, submission: s.id, round, voter: v.authority, winner: winner.authority, coin: p.coin })
const closeAtt = async (w: World, p: P, s: Sub) => ix.closeAttestation({ caller: w.admin, submission: s.id, pool: p.id, rentPayer: (await w.att(s.id))!.rentPayer, coin: p.coin })
const judge = async (w: World, s: Sub, payee: string | null) => w.judgeIx(s, { payee, remaining: await ix.replayAccounts(s.id, payee) })
/** What a runner account holds has to be what its numbers say. */
async function sound(w: World, p: P, rs: R[]) { for (const r of rs) { const d = w.data(r.id); if (!d) continue; const b = w.bondOf(r.id); assert.ok(b.bonded >= b.locked); if (p.coin) eq(await w.held(r.id, p.coin), b.bonded + b.unbonding); else eq(w.sol(r.id), w.rent(SIZE.runner) + b.bonded + b.unbonding) } }

test('create_pool: every bound', async () => {
  const w = await open(), no = async (o: Partial<ix.CreatePoolArgs>) => w.no([await ix.createPool({ creator: w.rich(), nonce: 1n, slashToPartyBps: 5000, lockAmount: LOCK, challengeSecs: 60, voteSecs: 300, unbondDelaySecs: 360, quorumWeight: LOCK, maxFuel: 1n, engineId: hashOf('e'), coin: null, ...o })])
  for (const o of [{ slashToPartyBps: 10_001 }, { lockAmount: 0n }, { maxFuel: 0n }, { challengeSecs: 59 }, { challengeSecs: 86_401, unbondDelaySecs: 10 ** 6 }, { voteSecs: 299 }, { voteSecs: 259_201, unbondDelaySecs: 10 ** 6 }, { unbondDelaySecs: 359 }, { quorumWeight: LOCK - 1n }]) eq(await no(o), 'InvalidPool', JSON.stringify(o, (_, v) => String(v)))
  eq(await no({ coin: w.mint(TOKEN_2022, [[1, new Uint8Array(108)]]) }), 'MintNotAccepted')
  const p = await w.pool(), a = w.poolOf(p.id); eq([a.creator, a.lockAmount, a.challengeSecs, a.voteSecs, a.unbondDelaySecs, a.quorumWeight, a.maxFuel, a.engineId, a.slashToPartyBps], [p.creator, LOCK, 60, 300, 360, LOCK, 10n ** 10n, hashOf('engine'), 5000])
})
for (const kind of ['SOL', 'token', 'token-2022']) test(`bond, unbond, withdraw, close in ${kind}`, async () => {
  const w = await open(), coin = kind === 'SOL' ? null : kind === 'token' ? w.mint() : w.mint(TOKEN_2022), p = await w.pool({ coin }), r = await w.runner(p, SOL), own = { authority: r.authority, pool: p.id, coin }
  if (coin) await w.fund(r.authority, coin, SOL)
  await w.ok([await ix.bond({ ...own, amount: SOL })]); eq(w.bondOf(r.id).bonded, 2n * SOL); await sound(w, p, [r])
  eq(w.no([await ix.bond({ ...own, amount: 0n })]), 'BondTooLow'); eq(w.no([await ix.closeRunner(own)]), 'BondLocked'); eq(w.no([await ix.withdraw(own)]), 'UnbondNotReady')
  eq(w.no([await ix.requestUnbond({ ...own, amount: 2n * SOL + 1n })]), 'BondLocked'); eq(w.no([await ix.requestUnbond({ ...own, amount: 0n })]), 'BondLocked')
  await w.ok([await ix.requestUnbond({ ...own, amount: SOL })], 'request_unbond'); await sound(w, p, [r]); w.wait(100); await w.ok([await ix.requestUnbond({ ...own, amount: SOL })])
  w.wait(300); eq(w.no([await ix.withdraw(own)]), 'UnbondNotReady', 'a second request starts the wait again'); w.wait(60)
  const had = coin ? await w.held(r.authority, coin) : w.sol(r.authority); await w.ok([await ix.withdraw(own)], 'withdraw')
  eq((coin ? await w.held(r.authority, coin) : w.sol(r.authority)) - had, 2n * SOL - (coin ? 0n : 5000n)); await sound(w, p, [r])
  if (coin) await w.fund(r.id, coin, 3n)
  await w.ok([await ix.closeRunner(own)], 'close_runner'); eq(w.data(r.id), null); if (coin) eq([w.data(await w.tokens(r.id, coin)), await w.held(r.authority, coin)], [null, 2n * SOL + 3n])
})
for (const kind of ['SOL', 'token', 'token-2022']) test(`a stranger can send a bond home in ${kind}, and only home`, async () => {
  const w = await open(), coin = kind === 'SOL' ? null : kind === 'token' ? w.mint() : w.mint(TOKEN_2022), p = await w.pool({ coin }), r = await w.runner(p, SOL), own = { authority: r.authority, pool: p.id, coin }, caller = w.rich(), held = async (a: R['id']) => (coin ? await w.held(a, coin) : w.sol(a))
  const retire = async () => [await ix.retire({ caller, authority: r.authority, pool: p.id })], thief = async (name: 'withdraw' | 'closeRunner') => { const i = await ix[name]({ ...own, caller }); i.accounts[1] = { address: caller, signer: false, writable: true }; return w.no([i]) }
  eq(w.no(await retire()), 'NotClosed'); await w.ok([await ix.setClosed({ authority: w.admin, closed: true })]); eq(w.no(await retire()), 'NotClosed', 'jobs can still be under way')
  w.wait(7_776_000 + 604_800, 1000n); eq(w.no(await retire()), 'NotClosed', 'to the second'); if (coin) await w.fund(r.authority, coin, SOL); await w.ok([await ix.bond({ ...own, amount: SOL })])
  w.wait(1); eq(w.no([await ix.bond({ ...own, amount: 1n })]), 'Closed'); eq(w.no([await ix.withdraw({ ...own, caller })]), 'UnbondNotReady')
  await w.ok(await retire(), 'retire'); eq([w.bondOf(r.id).bonded, w.bondOf(r.id).unbonding], [0n, 2n * SOL]); eq(w.no(await retire()), 'BondLocked', 'the time cannot be started again'); await sound(w, p, [r])
  eq(w.no([await ix.withdraw({ ...own, caller })]), 'UnbondNotReady'); eq(w.no([await ix.closeRunner({ ...own, caller })]), 'BondLocked'); w.wait(360)
  assert.notEqual(await thief('withdraw'), 'it went through')
  const had = await held(r.authority), active = w.bondOf(r.id).lastActive; await w.ok([await ix.withdraw({ ...own, caller })]); eq((await held(r.authority)) - had, 2n * SOL); eq(w.bondOf(r.id).lastActive, active, 'somebody else was active')
  assert.notEqual(await thief('closeRunner'), 'it went through')
  const rent = w.sol(r.authority), all = w.sol(r.id) + (coin ? w.sol(await w.tokens(r.id, coin)) : 0n); await w.ok([await ix.closeRunner({ ...own, caller })]); eq([w.sol(r.authority) - rent, w.data(r.id)], [all, null])
})
test('retire leaves what stands behind an answer', async () => {
  const w = await open(), p = await w.pool(), a = await w.runner(p, SOL), poster = w.rich(), j = await w.replayJob(p.id, { poster, deadline: w.now + 7_000_000 })
  await w.ok([await ix.setClosed({ authority: w.admin, closed: true })]); const s = await w.hand(j.id)
  await w.ok([await say(w, 'propose', p, a, s)]); w.wait(7_776_000 + 604_801, 1000n); await w.ok([await ix.retire({ caller: poster, authority: a.authority, pool: p.id })]); eq([w.bondOf(a.id).bonded, w.bondOf(a.id).locked], [LOCK, LOCK])
})

test('propose: every refusal, then a verdict nobody objects to', async () => {
  const w = await open(), p = await w.pool(), r = await w.runner(p), j = await w.replayJob(p.id), hidden = await w.commit(j.id), s = await w.hand(j.id), good = w.claim(s)
  const base = { authority: r.authority, job: j.id, submission: s.id, pool: p.id, ...good }, no = async (o: Partial<ix.ClaimArgs>) => w.no([await ix.propose({ ...base, ...o })])
  eq(await no({ submission: hidden.id }), 'NotRevealed'); eq(await no({ digest: hashOf('x') }), 'DigestMismatch'); eq(await no(w.claim(s, { units: 10n ** 9n + 1n })), 'FuelOverLimit')
  for (const c of [{ status: 0, reason: 0 }, { status: 3, reason: 1 }, { status: 1, reason: 1 }, { status: 2, reason: 0 }]) eq(await no(w.claim(s, c)), 'InvalidClaim')
  eq(await no(w.claim(s, { status: 2, reason: 20 })), 'GraceNotOver')
  const other = await w.replayJob(p.id), t = await w.hand(other.id); eq(await no({ job: other.id }), 'AttestationMismatch')
  const q = await w.pool(), rq = await w.runner(q); eq(await no({ pool: q.id, authority: rq.authority }), 'PoolMismatch')
  const small = await w.runner(p, LOCK - 1n); eq(await no({ authority: small.authority }), 'BondTooLow')
  const stub = await w.post({ verifier: STUB, checkData: packReplayCheck({ pool: p.id, fuelLimit: 1n }) }), u = await w.hand(stub.id); eq(await no({ job: stub.id, submission: u.id, ...w.claim(u) }), 'JobNotOpen')
  const quick = await w.replayJob(p.id, { verdictTimeoutSecs: 959 }), x = await w.hand(quick.id); eq(await no({ job: quick.id, submission: x.id, ...w.claim(x) }), 'TimeoutTooShort')
  const greedy = await w.replayJob(p.id, { checkData: packReplayCheck({ pool: p.id, fuelLimit: 10n ** 10n + 1n }) }), y = await w.hand(greedy.id); eq(await no({ job: greedy.id, submission: y.id, ...w.claim(y) }), 'FuelOverLimit')
  const odd = await w.replayJob(p.id, { checkData: concat(packReplayCheck({ pool: p.id, fuelLimit: 1n }), u8(0)) }), z = await w.hand(odd.id); eq(await no({ job: odd.id, submission: z.id, ...w.claim(z) }), 'PoolMismatch')

  eq(w.no([await judge(w, s, null)]), 'NotHead')
  await w.ok([await ix.propose({ ...base })], 'propose'); eq(w.bondOf(r.id).locked, LOCK); const a = (await w.att(s.id))!
  eq([a.state, a.round, a.rentPayer, a.proposed.runner, a.proposed.digest, a.challengeEndsAt, a.submissionCommitSlot], [ATT.proposed, 0, r.authority, r.id, good.digest, w.now + 60, w.sub(s.id).commitSlot])
  eq(await no({}), 'AlreadyProposed'); eq(w.no([await ix.release({ caller: w.admin, submission: s.id, proposer: r.id, pool: p.id })]), 'ChallengeWindowOpen'); eq(w.no([await closeAtt(w, p, s)]), 'WrongState')
  w.wait(170, 420n); await w.ok([ix.skip({ caller: w.admin, job: j.id, submission: hidden.id })])
  // final the moment the window is over: no transaction is needed first
  const had = w.sol(r.authority); eq(w.no([await w.judgeIx(s, { payee: w.rich(), remaining: await ix.replayAccounts(s.id, w.rich()) })]), 'AttestationMismatch'); eq(w.no([await w.judgeIx(s, { payee: r.authority, remaining: [] })]), 'AttestationMismatch'); eq(w.no([await w.judgeIx(s, { payee: r.authority, remaining: [someone(), r.authority] })]), 'AttestationMismatch')
  eq(w.no([await w.judgeIx(s, { payee: null, remaining: await ix.replayAccounts(s.id, r.authority) })]), 'PayeeMismatch')
  await w.ok([await judge(w, s, r.authority)], 'judge replay'); eq([w.sub(s.id).digest, w.sub(s.id).payee, w.job(j.id).state, w.sol(r.authority) - had], [good.digest, r.authority, 1, 1_000_000n])
  eq(w.no([await closeAtt(w, p, s)]), 'WrongState'); await w.ok([await ix.release({ caller: w.admin, submission: s.id, proposer: r.id, pool: p.id })], 'release'); eq(w.bondOf(r.id).locked, 0n); eq((await w.att(s.id))!.outcome, 1)
  const rent = w.sol(r.authority); await w.ok([await closeAtt(w, p, s)], 'close_attestation'); eq(w.sol(r.authority) - rent, w.rent(SIZE.attestation)); eq(await w.att(s.id), null)
  await w.ok([await say(w, 'propose', p, r, t)]); w.wait(301); eq(w.no([await say(w, 'propose', p, r, t, { status: 2, reason: 20 })]), 'AlreadyProposed'); await sound(w, p, [r, small])
})
test('a verdict is pending until its window is over, and the escrow says so', async () => {
  const w = await open(), p = await w.pool(), r = await w.runner(p), j = await w.replayJob(p.id), s = await w.hand(j.id)
  eq(w.no([await judge(w, s, null)]), 'VerdictPending'); await w.ok([await say(w, 'propose', p, r, s)]); w.wait(59); eq(w.no([await judge(w, s, r.authority)]), 'VerdictPending'); w.wait(1); await w.ok([await judge(w, s, r.authority)])
  // work nobody can fetch: only after five minutes
  const k = await w.replayJob(p.id), t = await w.hand(k.id); w.wait(299); eq(w.no([await say(w, 'propose', p, r, t, { status: 2, reason: 20 })]), 'GraceNotOver'); w.wait(1); await w.ok([await say(w, 'propose', p, r, t, { status: 2, reason: 20 })])
})
test('challenge: every refusal', async () => {
  const w = await open(), p = await w.pool(), a = await w.runner(p), b = await w.runner(p), c = await w.runner(p), j = await w.replayJob(p.id), s = await w.hand(j.id), t = await w.hand(j.id)
  assert.notEqual(w.no([await say(w, 'challenge', p, b, s, { status: 2 })]), 'it went through'); await w.ok([await say(w, 'propose', p, a, s)]); await w.ok([await say(w, 'propose', p, a, t)])
  eq(w.no([await say(w, 'challenge', p, a, s, { status: 2 })]), 'SelfChallenge'); eq(w.no([await say(w, 'challenge', p, b, s)]), 'SameVerdict'); eq(w.no([await ix.challenge({ authority: b.authority, job: s.job, submission: s.id, pool: p.id, claim: w.claim(s, { status: 2 }).claim, digest: hashOf('no') })]), 'DigestMismatch')
  eq(w.no([await voteIx(p, c, s, 1)]), 'WrongState'); eq(w.no([await resolveIx(w, p, s, a, b)]), 'WrongState')
  await w.ok([await say(w, 'challenge', p, b, s, { status: 2 })], 'challenge'); eq([w.bondOf(b.id).locked, w.bondOf(b.id).challenges, (await w.att(s.id))!.voteEndsAt], [LOCK, 1, w.now + 300]); eq(w.no([await say(w, 'challenge', p, c, s, { status: 2 })]), 'AlreadyChallenged'); eq(w.no([await say(w, 'propose', p, c, s)]), 'AlreadyProposed')
  eq(w.no([await ix.release({ caller: w.admin, submission: s.id, proposer: a.id, pool: p.id })]), 'WrongState'); w.wait(60); eq(w.no([await say(w, 'challenge', p, b, t, { status: 2 })]), 'ChallengeWindowClosed'); eq(w.no([await judge(w, s, a.authority)]), 'VerdictPending')
  await w.ok([await ix.release({ caller: w.admin, submission: t.id, proposer: a.id, pool: p.id })]); eq(w.no([await say(w, 'challenge', p, b, t, { status: 2 })]), 'WrongState')
})
test('vote: every refusal', async () => {
  const w = await open(), p = await w.pool(), a = await w.runner(p), b = await w.runner(p), c = await w.runner(p), poor = await w.runner(p, LOCK - 1n), j = await w.replayJob(p.id), s = await w.hand(j.id)
  await w.ok([await say(w, 'propose', p, a, s)]); await w.ok([await say(w, 'challenge', p, b, s, { status: 2 })])
  eq(w.no([await voteIx(p, a, s, 1)]), 'PartyCannotVote'); eq(w.no([await voteIx(p, b, s, 2)]), 'PartyCannotVote'); eq(w.no([await voteIx(p, poor, s, 2)]), 'BondTooLow'); for (const side of [0, 4]) eq(w.no([await voteIx(p, c, s, side)]), 'InvalidClaim')
  await w.ok([await voteIx(p, c, s, 1)], 'vote'); eq(w.voteOf(await pda.vote(await pda.attestation(s.id), 0, c.id)).weight, SOL); eq(w.no([await voteIx(p, c, s, 2)]), 'AlreadyVoted'); eq(w.no([await settleIx(w, p, s, c, a)]), 'NotResolved'); eq(w.no([await resolveIx(w, p, s, a, b)]), 'VoteWindowOpen')
  const q = await w.pool(), d = await w.runner(q); eq(w.no([await voteIx(q, d, s, 1)]), 'PoolMismatch')
  w.wait(300); const late = await w.runner(p); eq(w.no([await voteIx(p, late, s, 1)]), 'VoteWindowClosed'); eq(w.no([await resolveIx(w, p, s, b, a)]), 'AttestationMismatch')
})

/** Two parties, up to four voters with their side and weight in tenths, and what must come of it. */
const L = LOCK, HALF = LOCK / 2n
interface Case { name: string; votes: [side: number, tenths: bigint][]; quorum?: bigint; bps?: number; outcome: string; /** Change of the bond: proposer, challenger, then each voter. */ change: bigint[] }
const cases: Case[] = [
  { name: 'nobody votes', votes: [], outcome: 'undecided', change: [0n, 0n] },
  { name: 'too few votes', votes: [[1, 10n]], quorum: 11n, outcome: 'undecided', change: [0n, 0n, 0n] },
  { name: 'a tie', votes: [[1, 10n], [2, 10n]], outcome: 'undecided', change: [0n, 0n, 0n, 0n] },
  { name: 'a tie with neither', votes: [[2, 10n], [3, 10n], [1, 5n]], outcome: 'undecided', change: [0n, 0n, 0n, 0n, 0n] },
  { name: 'the proposal stands', votes: [[1, 10n], [1, 30n], [2, 10n], [3, 10n]], outcome: 'proposed_stands', change: [HALF + L, -L, HALF / 4n, (HALF * 3n) / 4n, -L, 0n] },
  { name: 'the challenge wins', votes: [[2, 20n], [1, 10n], [3, 10n]], outcome: 'challenge_wins', change: [-L, HALF + L, HALF, -L, 0n] },
  { name: 'both are wrong', votes: [[3, 20n], [1, 10n], [2, 5n], [3, 10n]], outcome: 'both_wrong', change: [-L, -L, (2n * L * 2n) / 3n, 0n, 0n, (2n * L) / 3n] },
  { name: 'everything to the winner', votes: [[1, 10n]], bps: 10_000, outcome: 'proposed_stands', change: [L, -L, 0n] },
  { name: 'everything to the voters', votes: [[1, 10n]], bps: 0, outcome: 'proposed_stands', change: [0n, -L, L] },
]
for (const kind of ['SOL', 'token']) for (const c of cases) test(`dispute in ${kind}: ${c.name}`, async () => {
  const w = await open(), coin = kind === 'SOL' ? null : w.mint(), p = await w.pool({ coin, slashToPartyBps: c.bps ?? 5000, quorumWeight: ((c.quorum ?? 1n) * SOL) / 10n }), a = await w.runner(p), b = await w.runner(p), voters: R[] = []; for (const v of c.votes) voters.push(await w.runner(p, (v[1] * SOL) / 10n))
  const all = [a, b, ...voters], start = all.map((r) => w.bondOf(r.id).bonded), j = await w.replayJob(p.id), s = await w.hand(j.id)
  const mine = w.claim(s), yours = w.claim(s, { status: 2 })
  await w.ok([await say(w, 'propose', p, a, s)]); await w.ok([await say(w, 'challenge', p, b, s, { status: 2 })]); for (const [i, v] of c.votes.entries()) await w.ok([await voteIx(p, voters[i]!, s, v[0])])
  eq(all.map((r) => w.bondOf(r.id).locked), all.map(() => LOCK)); w.wait(300)
  const e = (await w.ok([await resolveIx(w, p, s, a, b)], coin ? 'resolve token' : 'resolve')).events[0]!; eq([e.type, e.data.outcome, e.data.round], ['verdict.resolved', c.outcome, 0]); await sound(w, p, all)
  const won = c.outcome === 'proposed_stands' ? a : c.outcome === 'challenge_wins' ? b : null; eq(e.data.finalDigest, won === a ? mine.digest : won === b ? yours.digest : null)
  if (!won) { eq([(await w.att(s.id))!.state, (await w.att(s.id))!.round], [ATT.none, 1]); if (voters.length) eq(w.no([await say(w, 'propose', p, a, s)]), 'VotesUnsettled') }
  // the order of settling does not matter
  for (const v of [...voters].reverse()) { const rent = w.sol(v.authority); await w.ok([await settleIx(w, p, s, v, won ?? v)], coin ? 'settle_vote token' : 'settle_vote'); eq(w.sol(v.authority) - rent, w.rent(SIZE.vote)); await sound(w, p, all) }
  eq(all.map((r, i) => w.bondOf(r.id).bonded - start[i]!), c.change); eq(all.map((r) => w.bondOf(r.id).locked), all.map(() => 0n))
  eq([w.bondOf(a.id).disputesWon, w.bondOf(a.id).disputesLost, w.bondOf(b.id).disputesWon, w.bondOf(b.id).disputesLost], c.outcome === 'undecided' ? [0, 0, 0, 0] : c.outcome === 'both_wrong' ? [0, 1, 0, 1] : won === a ? [1, 0, 0, 1] : [0, 1, 1, 0])
  if (won) { await w.ok([await judge(w, s, won.authority)]); eq([w.sub(s.id).state, w.sub(s.id).payee], [won === a ? 2 : 3, won.authority]) }
  else { eq(w.no([await judge(w, s, null)]), 'VerdictPending'); await w.ok([await say(w, 'propose', p, b, s, { status: 2 })]); const t = (await w.att(s.id))!; eq([t.round, t.voters, t.slashPot, t.challenge.at], [1, 0, 0n, 0]); w.wait(60); await w.ok([await judge(w, s, b.authority)]); await w.ok([await ix.release({ caller: w.admin, submission: s.id, proposer: b.id, pool: p.id })]) }
  // what rounding and undivided pots leave goes to whoever paid for the record; nothing stays behind
  const payer = a.authority, att = await pda.attestation(s.id), left = coin ? await w.held(att, coin) : w.sol(att) - w.rent(SIZE.attestation), had = coin ? await w.held(payer, coin) : w.sol(payer)
  await w.ok([await closeAtt(w, p, s)], coin ? 'close_attestation token' : 'close_attestation'); eq((coin ? await w.held(payer, coin) : w.sol(payer)) - had, left + (coin ? 0n : w.rent(SIZE.attestation))); eq(w.data(att), null); if (coin) eq(w.data(await w.tokens(att, coin)), null)
  assert.ok(left >= 0n && left < 4n); await sound(w, p, all); eq(all.reduce((n, r) => n + w.bondOf(r.id).bonded, 0n) + left, start.reduce((n, x) => n + x, 0n))
})
for (const kind of ['SOL', 'token']) test(`the winner closed its account before a vote was settled, in ${kind}`, async () => {
  const w = await open(), coin = kind === 'SOL' ? null : w.mint(), p = await w.pool({ coin }), a = await w.runner(p), b = await w.runner(p), v = await w.runner(p, 2n * SOL), x = await w.runner(p, SOL), j = await w.replayJob(p.id), s = await w.hand(j.id)
  await w.ok([await say(w, 'propose', p, a, s)]); await w.ok([await say(w, 'challenge', p, b, s, { status: 2 })]); await w.ok([await voteIx(p, v, s, 1)]); await w.ok([await voteIx(p, x, s, 2)]); w.wait(300); await w.ok([await resolveIx(w, p, s, a, b)])
  const own = { authority: a.authority, pool: p.id, coin }; await w.ok([await ix.requestUnbond({ ...own, amount: w.bondOf(a.id).bonded })]); w.wait(360); await w.ok([await ix.withdraw(own)]); await w.ok([await ix.closeRunner(own)]); eq(w.data(a.id), null)
  const wrong = await settleIx(w, p, s, x, b); eq(w.no([wrong]), 'AttestationMismatch'); const had = coin ? await w.held(a.authority, coin) : w.sol(a.authority)
  await w.ok([await settleIx(w, p, s, x, a)]); eq((coin ? await w.held(a.authority, coin) : w.sol(a.authority)) - had, LOCK); eq(w.bondOf(x.id).bonded, SOL - LOCK); await sound(w, p, [b, v, x])
  // the verdict still names its author
  await w.ok([await judge(w, s, a.authority)]); eq(w.sub(s.id).payee, a.authority)
})
test('a record left over from an earlier submission at the address', async () => {
  const w = await open(), p = await w.pool(), a = await w.runner(p), b = await w.runner(p), v = await w.runner(p), poster = w.rich(), first = await w.replayJob(p.id, { poster, nonce: 9n }), s = await w.hand(first.id)
  await w.ok([await say(w, 'propose', p, a, s)]); await w.ok([await say(w, 'challenge', p, b, s, { status: 2 })]); await w.ok([await voteIx(p, v, s, 1)]); w.wait(300); await w.ok([await resolveIx(w, p, s, a, b)]); await w.ok([await judge(w, s, a.authority)])
  await w.ok([await ix.closeJob({ caller: poster, poster, job: first.id })]); await w.ok([ix.closeSubmission({ caller: w.admin, submission: s.id, worker: s.worker, job: first.id })])
  await w.replayJob(p.id, { poster, nonce: 9n }); const t = await w.hand(first.id); eq(t.id, s.id)
  eq(w.no([await judge(w, t, null)]), 'VerdictPending', 'the old verdict says nothing about new work')
  eq(w.no([await say(w, 'challenge', p, b, t, { status: 2 })]), 'AttestationMismatch'); eq(w.no([await say(w, 'propose', p, b, t)]), 'VotesUnsettled')
  await w.ok([await settleIx(w, p, s, v, a)]); await w.ok([await say(w, 'propose', p, b, t)]); const r = (await w.att(t.id))!; eq([r.round, r.rentPayer, r.submissionCommitSlot], [1, a.authority, w.sub(t.id).commitSlot])
  await w.ok([await say(w, 'challenge', p, a, t, { status: 2 })]); await w.ok([await voteIx(p, v, t, 2, 1)]); w.wait(300); await w.ok([await resolveIx(w, p, t, b, a)]); await w.ok([await settleIx(w, p, t, v, a, 1)]); await w.ok([await judge(w, t, a.authority)]); eq(w.sub(t.id).state, 3); await sound(w, p, [a, b, v]); await w.ok([await closeAtt(w, p, t)])
})
test('a leftover record can also be closed, and its number starts again', async () => {
  const w = await open(), p = await w.pool(), a = await w.runner(p), poster = w.rich(), j = await w.replayJob(p.id, { poster, nonce: 9n }), s = await w.hand(j.id)
  await w.ok([await say(w, 'propose', p, a, s)]); w.wait(60); await w.ok([await judge(w, s, a.authority)]); await w.ok([await ix.closeJob({ caller: poster, poster, job: j.id })]); await w.ok([ix.closeSubmission({ caller: w.admin, submission: s.id, worker: s.worker, job: j.id })])
  await w.replayJob(p.id, { poster, nonce: 9n }); const t = await w.hand(j.id); eq(w.no([await say(w, 'propose', p, a, t)]), 'VotesUnsettled', 'the lock of the old proposal is still there'); eq(w.no([await closeAtt(w, p, t)]), 'WrongState')
  await w.ok([await ix.release({ caller: w.admin, submission: s.id, proposer: a.id, pool: p.id })]); await w.ok([await closeAtt(w, p, t)]); await w.ok([await say(w, 'propose', p, a, t)]); eq((await w.att(t.id))!.round, 0)
})
test('no money appears or gets stuck over many random disputes', async () => {
  let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
  const w = await open(), p = await w.pool({ slashToPartyBps: 3333, lockAmount: LOCK + 7n, quorumWeight: SOL }), rs: R[] = []; for (let i = 0; i < 7; i++) rs.push(await w.runner(p, 3n * SOL + BigInt(rnd(1000)))); const start = rs.reduce((n, r) => n + w.bondOf(r.id).bonded, 0n)
  const live: { s: Sub; a: R; b: R | null; votes: R[]; end: number }[] = []; let left = 0n, ended: Record<string, number> = {}
  const finish = async (x: (typeof live)[number]) => {
    if (w.now < x.end) w.wait(x.end - w.now)
    if (!x.b) await w.ok([await ix.release({ caller: w.admin, submission: x.s.id, proposer: x.a.id, pool: p.id })])
    else { const e = (await w.ok([await resolveIx(w, p, x.s, x.a, x.b)])).events[0]!, o = String(e.data.outcome); ended[o] = (ended[o] ?? 0) + 1; const won = o === 'proposed_stands' ? x.a : o === 'challenge_wins' ? x.b : null; for (const v of x.votes) await w.ok([await settleIx(w, p, x.s, v, won ?? v)]) }
    w.wait(15_000); const st = await w.standing(x.s.id); if (w.sub(x.s.id).state === 1) await w.ok([st ? await judge(w, x.s, st) : ix.forceExpire({ caller: w.admin, job: x.s.job, submission: x.s.id })])
    const att = await pda.attestation(x.s.id); left += w.sol(att) - w.rent(SIZE.attestation); await w.ok([await closeAtt(w, p, x.s)]); await sound(w, p, rs)
  }
  for (let n = 0; n < 45; n++) {
    const j = await w.replayJob(p.id, { deadline: w.now + 7_000_000 }), s = await w.hand(j.id), free = rs.filter((r) => { const b = w.bondOf(r.id); return b.bonded - b.locked >= LOCK + 7n }).sort(() => rnd(3) - 1); if (free.length < 2) { await finish(live.shift()!); continue }
    const a = free[0]!, b = rnd(4) ? free[1]! : null, votes: R[] = []; await w.ok([await say(w, 'propose', p, a, s)])
    if (b) { await w.ok([await say(w, 'challenge', p, b, s, { status: 2 })]); for (const v of free.slice(2)) if (rnd(3)) { await w.ok([await voteIx(p, v, s, 1 + rnd(3))]); votes.push(v) } }
    live.push({ s, a, b, votes, end: w.now + (b ? 300 : 60) }); await sound(w, p, rs); if (live.length > 3) await finish(live.splice(rnd(live.length), 1)[0]!)
  }
  while (live.length) await finish(live.shift()!)
  eq(rs.map((r) => w.bondOf(r.id).locked), rs.map(() => 0n)); eq(rs.reduce((n, r) => n + w.bondOf(r.id).bonded, 0n) + left, start); assert.ok(Object.keys(ended).length >= 3, JSON.stringify(ended))
})
