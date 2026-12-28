import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { concat, key, u8 } from '../../packages/sdk/src/bytes.ts'
import { SIZE } from '../../packages/sdk/src/programs.ts'
import { SOL, TOKEN, TOKEN_2022, World, bytes, ix, someone, type Post } from './world.ts'

const eq: typeof assert.deepEqual = assert.deepEqual, w = await World.open(), JOB = w.rent(SIZE.job), VAULT = w.rent(SIZE.tokenAccount), R = 1_000_000n
type Coin = NonNullable<ix.Coin>
after(() => { if (process.env.CU) console.log(Object.fromEntries([...w.cu].map(([k, v]) => [k, `${Math.min(...v)} to ${Math.max(...v)}`]))) })
async function post(coin: Coin, o: Partial<Post> = {}, x = w) { const poster = x.rich(); await x.fund(poster, coin, 10n * R); return x.post({ poster, coin, reward: R, checkData: u8(0), ...o }) }
const freeze = (coin: Coin, account: string, by: string, thaw = false) => ({ programId: coin.program, data: new Uint8Array([thaw ? 11 : 10]), accounts: [{ address: account, signer: false, writable: true }, { address: coin.mint, signer: false, writable: false }, { address: by, signer: true, writable: false }] })
/** A plain token-2022 mint carries at least its account type, so a harmless extension is used. Metadata pointer: authority and address. */
const POINTER: [number, Uint8Array] = [18, new Uint8Array(64)]

for (const [name, make] of [['token program', () => w.mint(TOKEN)], ['token-2022', () => w.mint(TOKEN_2022, [POINTER])], ['token-2022 without extensions', () => w.mint(TOKEN_2022)]] as const) test(`${name}: post, fail, pass, everything out`, async () => {
  const coin = make(), j = await post(coin), had = w.sol(j.poster)
  eq([await w.held(j.id, coin), await w.held(j.poster, coin), w.sol(j.id), w.job(j.id).rewardMint], [R + R / 100n, 9n * R - R / 100n, JOB + 1_000_000n, coin.mint])
  const bad = await w.hand(j.id), good = await w.hand(j.id)
  await w.ok([await w.judgeIx(bad, { coin, witness: u8(1) })]); eq(await w.held(j.id, coin), R + R / 100n)
  // somebody sends tokens to the vault: they go to the worker, and the vault still closes
  await w.fund(j.id, coin, 5n); await w.ok([await w.judgeIx(good, { coin })], 'judge token')
  eq([await w.held(good.worker, coin), await w.held(w.service, coin), w.data(await w.tokens(j.id, coin)), w.sol(j.poster) - had], [R + 5n, R / 100n, null, coin.program === TOKEN ? VAULT : w.rent(170)])
  eq([w.sol(j.id), w.job(j.id).state], [JOB + 1_000_000n, 1])
})
test('refund in tokens brings the whole vault back', async () => {
  const x = await World.open(), coin = x.mint(), j = await post(coin, { deadline: x.now + 600 }, x), had = x.sol(j.poster); await x.fund(j.id, coin, 7n); x.wait(601)
  eq(x.no([await ix.refund({ caller: x.rich(), job: j.id, poster: j.poster, coin: null })]), 'AccountNotEnoughKeys')
  const other = x.mint(); assert.notEqual(x.no([await ix.refund({ caller: x.rich(), job: j.id, poster: j.poster, coin: other })]), 'it went through')
  await x.ok([await ix.refund({ caller: x.rich(), job: j.id, poster: j.poster, coin })], 'refund token')
  eq([await x.held(j.poster, coin), x.sol(j.poster) - had, x.data(j.id)], [10n * R + 7n, JOB + 1_000_000n + VAULT, null])
})
test('which mints are taken', async () => {
  const no = async (coin: Coin) => { const poster = w.rich(); return w.no([await ix.createJob(w.draft({ poster, coin, reward: R }))]) }, name = (n: number, size = 8): [number, Uint8Array] => [n, new Uint8Array(size)]
  // every type the token program knows, by its number
  for (const n of [1, 4, 9, 12, 14, 16, 24, 26, 27, 28, 999]) eq(await no(w.mint(TOKEN_2022, [POINTER, name(n)])), 'MintNotAccepted', `extension ${n}`)
  for (const n of [3, 10, 18, 19, 20, 21, 22, 23, 25]) assert.notEqual(await no(w.mint(TOKEN_2022, [name(n)])), 'MintNotAccepted', `extension ${n}`)
  const fake = someone(); w.put(fake, w.rich(), new Uint8Array(82)); eq(await no({ mint: fake, program: TOKEN }), 'MintNotAccepted')
  const account = w.rich(), coin = w.mint(), ata = await w.fund(account, coin, 1n); eq(await no({ mint: ata, program: TOKEN }), 'MintNotAccepted', 'a token account is not a mint')
  const blank = someone(); w.put(blank, TOKEN, new Uint8Array(82)); eq(await no({ mint: blank, program: TOKEN }), 'MintNotAccepted', 'a mint nobody has set up')
  const cut = someone(); w.put(cut, TOKEN_2022, concat(w.data(coin.mint)!, new Uint8Array(83), u8(1), new Uint8Array([18, 0, 200, 0]))); eq(await no({ mint: cut, program: TOKEN_2022 }), 'MintNotAccepted', 'an extension longer than the account')
})
test('accounts of somebody else are refused', async () => {
  const coin = w.mint(), poster = w.rich(); await w.fund(poster, coin, 10n * R); const d = w.draft({ poster, coin, reward: R }), i = await ix.createJob(d), thief = w.rich(), ata = await w.fund(thief, coin, 0n)
  const swapped = { ...i, accounts: i.accounts.map((a, k) => (k === 8 ? { ...a, address: ata } : a)) }; eq(w.no([swapped]), 'ConstraintAssociated')
  const rich = await w.fund(w.rich(), coin, 10n * R), stolen = { ...i, accounts: i.accounts.map((a, k) => (k === 9 ? { ...a, address: rich } : a)) }; assert.match(w.no([stolen]), /custom|0x4|owner/i)
  await w.ok([i]); const job = (await import('./world.ts')).pda.job(poster, d.nonce), s = await w.hand(await job), g = await w.judgeIx(s, { coin, witness: u8(0) })
  for (const k of [10, 11, 12]) eq(w.no([{ ...g, accounts: g.accounts.map((a, n) => (n === k ? { ...a, address: ata } : a)) }]), 'ConstraintAssociated', String(k))
  eq(w.no([{ ...g, accounts: g.accounts.map((a, n) => (n === 13 ? { ...a, address: thief } : a)) }]), 'ConstraintAddress')
  await w.ok([g])
})
test('a frozen service account gives its part to the worker, a frozen worker waits for the way out', async () => {
  const x = await World.open(), judge = x.rich(), coin = x.mint(TOKEN, [], judge), j = await post(coin, { verdictTimeoutSecs: 600 }, x), s = await x.hand(j.id), service = await x.fund(x.service, coin, 0n)
  await x.ok([freeze(coin, service, judge)]); await x.ok([await x.judgeIx(s, { coin })]); eq([await x.held(s.worker, coin), x.data(await x.tokens(j.id, coin))], [R + R / 100n, null])
  await x.ok([freeze(coin, service, judge, true)])
  const k = await post(coin, { verdictTimeoutSecs: 600, deadline: x.now + 600 }, x), t = await x.hand(k.id), mine = await x.fund(t.worker, coin, 0n); await x.ok([freeze(coin, mine, judge)])
  assert.match(x.no([await x.judgeIx(t, { coin })]), /custom 17|frozen/i); eq(x.job(k.id).state, 0); x.wait(1201)
  await x.ok([ix.forceExpire({ caller: x.admin, job: k.id, submission: t.id })]); await x.ok([await ix.refund({ caller: x.admin, job: k.id, poster: k.poster, coin })]); eq(await x.held(k.poster, coin), 10n * R)
})
test('no reward in an amount the vault did not get', async () => {
  const coin = w.mint(), poster = w.rich(); await w.fund(poster, coin, R); assert.match(w.no([await ix.createJob(w.draft({ poster, coin, reward: R }))]), /custom 1$/, 'the service amount is missing')
  assert.ok(key(coin.mint).length && bytes(1) && SOL)
})
