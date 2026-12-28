import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { hashOf, hex, unhex, utf8 } from '../src/bytes.ts'
import { EngineError, loadEngine, runCheck, type RunInput } from '../src/engine.ts'

const root = new URL('../../../', import.meta.url).pathname
const file = readdirSync(`${root}registry/engine`).find((f) => f.endsWith('.wasm'))!
const id = file.slice(0, 64), bytes = new Uint8Array(readFileSync(`${root}registry/engine/${file}`))
const engine = await loadEngine(bytes, id)

interface Case { name: string; check: string; params: string; artifact: string; seed: string; fuel: string; status: number; reason: number; score: string; units: string; output: string; digest: string }
const cases = JSON.parse(readFileSync(`${root}engine/cases/cases.json`, 'utf8')) as Case[]
/** Hex, where `*count,byte;` stands for a run of equal bytes. */
const blob = (s: string) => unhex(s.replace(/\*(\d+),(..);/g, (_, n: string, b: string) => b.repeat(Number(n))))
const input = (c: Case): RunInput => ({ check: blob(c.check), params: blob(c.params), artifact: blob(c.artifact), seed: c.seed, fuelLimit: c.fuel })
const row = (c: Case) => [c.status, c.reason, c.score, c.units, c.digest, c.output].join()
async function run(c: Case, sliceUnits?: number) {
  const { verdict: v, output } = await runCheck(engine, input(c), { sliceUnits })
  return [v.status === 'pass' ? 1 : 2, v.reason, v.score, v.units, v.digest, hex(output)].join()
}

test('the engine file is what its name says', () => assert.equal(hashOf(bytes), id))

test('every conformance case gives the verdict of the native build', async (t) => {
  assert.ok(cases.length > 100)
  for (const c of cases) await t.test(c.name, async () => assert.equal(await run(c), row(c)))
})

test('slices do not change a verdict', async () => {
  for (const c of cases) for (const slice of [1, 7, 1000, 777_777]) if (Number(c.units) / slice < 2000) assert.equal(await run(c, slice), row(c), `${c.name} in slices of ${slice}`)
})

test('the native build of this machine agrees', { skip: !process.env.SANDBOX_BIN || !existsSync(process.env.SANDBOX_BIN) }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cases-'))
  const put = (name: string, s: string) => { if (!s) return '-'; const p = join(dir, name); writeFileSync(p, blob(s)); return p }
  const lines = cases.map((c) => [c.name, put(`${c.name}.c`, c.check), put(`${c.name}.p`, c.params), put(`${c.name}.a`, c.artifact), c.seed, c.fuel, 0].join('\t'))
  const out = execFileSync(process.env.SANDBOX_BIN!, { input: `${lines.join('\n')}\n`, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').slice(0, -1)
  assert.deepEqual(out, cases.map((c) => [c.name, c.status, c.reason, c.score, c.units, c.digest, c.output].join('\t')))
})

test('a run can be watched and stopped', async () => {
  const long = cases.find((c) => c.name === 'loop_5e7')!, stop = new AbortController(), seen: bigint[] = []
  const run = runCheck(engine, input(long), { sliceUnits: 1_000_000, signal: stop.signal, onProgress: (p) => { seen.push(BigInt(p.unitsUsed)); if (seen.length === 5) stop.abort() } })
  await assert.rejects(run, (e) => e instanceof EngineError && e.code === 'aborted')
  assert.equal(seen.length, 5)
  assert.ok(seen.every((u, i) => u >= BigInt(i + 1) * 900_000n && u <= BigInt(i + 1) * 1_000_000n))
  await assert.rejects(runCheck(engine, input(long), { signal: AbortSignal.abort() }), { code: 'aborted' })
})

test('another file is refused', async () => {
  await assert.rejects(loadEngine(bytes, '00'.repeat(32)), { code: 'hash_mismatch' })
  await assert.rejects(loadEngine(utf8('no engine')), { code: 'engine_unavailable' })
  await assert.rejects(loadEngine(Promise.resolve(new Response('', { status: 404 }))), { code: 'engine_unavailable' })
  assert.equal((await loadEngine(new Response(bytes))).id, id)
})

test('names and text of a verdict', async () => {
  const of = async (name: string) => (await runCheck(engine, input(cases.find((c) => c.name === name)!))).verdict
  assert.deepEqual([(await of('output_last_wins')).outputText, (await of('output_last_wins')).reasonId], ['second', 'ok'])
  assert.deepEqual([(await of('dropped_on_trap')).outputText, (await of('dropped_on_trap')).reasonId], [null, 'trap'])
  assert.equal((await of('rust_sha_1')).outputText, null)
})
