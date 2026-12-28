import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { OverLimit, Purse, readLimits } from '../src/limits.ts'

const dir = mkdtempSync(join(tmpdir(), 'purse-')), file = (n: string) => join(dir, n, 'spent.json'); after(() => rmSync(dir, { recursive: true, force: true }))
const limits = { deposit: 5n, post: 0n, daily: 12n }

test('the limits come from the operator, and posting is off until allowed', () => {
  assert.deepEqual(readLimits({}), { deposit: 5_000_000n, post: 0n, daily: 50_000_000n }); assert.equal(readLimits({ MAX_POST_LAMPORTS: '7' }).post, 7n); assert.throws(() => readLimits({ MAX_DAILY_LAMPORTS: '1.5' })); assert.throws(() => readLimits({ MAX_DAILY_LAMPORTS: '-1' }))
  assert.throws(() => new Purse(limits, file('a')).take('post', 1n), /switched off/)
})
test('one deposit and the day are both limits', () => {
  const p = new Purse(limits, file('b')); assert.throws(() => p.take('deposit', 6n), OverLimit); p.take('deposit', 5n)(); p.take('deposit', 5n)(); assert.equal(p.left, 2n); assert.throws(() => p.take('deposit', 3n), /left for today/); p.take('deposit', 2n)(); assert.equal(p.left, 0n)
})
test('what was not spent comes back once, and a crash keeps it spent', () => {
  const p = new Purse(limits, file('c')), done = p.take('deposit', 5n); assert.equal(p.left, 7n); assert.equal(new Purse(limits, file('c')).left, 7n); done(5n); done(5n); assert.equal(p.left, 12n); assert.equal(new Purse(limits, file('c')).left, 12n)
  assert.equal(statSync(file('c')).mode & 0o077, 0)
})
