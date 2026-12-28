import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { base64, hashOf, unhex, utf8 } from '../src/bytes.ts'
import { paramsOf, type Values } from '../src/encoders.ts'
import { loadEngine, runCheck, tryReference } from '../src/engine.ts'
import { readRegistry, type Manifest } from '../src/registry.ts'

const dir = new URL('../../../registry/', import.meta.url).pathname
const { data, engine: file, checks } = readRegistry(dir), engine = await loadEngine(file.bytes, file.id)
const template = (id: string) => data.templates.find((t) => t.id === id)!
const guest = (name: string) => new Uint8Array(readFileSync(`${dir}samples/code.match-reference/${name}.wasm`))
/** Runs a template as a job would: the limit of its manifest, a seed of zeros. */
async function run(id: string, values: Values | Uint8Array, work: string | Uint8Array, o: { seed?: string; fuel?: bigint } = {}) {
  const t = template(id), params = values instanceof Uint8Array ? values : paramsOf(t.fields, values)
  return (await runCheck(engine, { check: checks.get(t.checkHash)!, params, artifact: typeof work === 'string' ? utf8(work) : work, seed: o.seed, fuelLimit: o.fuel ?? t.fuelLimit })).verdict
}
/** Rows of: values, work, the sentence, and the score when it matters. A sentence that starts with ✓ passes. */
type Row = [values: Values, work: string, says: string, score?: string]
const table = (id: string, rows: Row[]) => test(id, async () => {
  for (const [values, work, says, score] of rows) {
    const v = await run(id, values, work), pass = says.startsWith('✓ ')
    assert.equal(`${v.status === 'pass' ? '✓ ' : ''}${v.outputText}`, says, JSON.stringify([values, work.slice(0, 200)]))
    assert.equal(v.reason, pass ? 0 : 1)
    if (score !== undefined) assert.equal(v.score, score, work.slice(0, 200))
  }
})

test('every vector of every manifest comes out bit for bit', async () => {
  let n = 0
  for (const t of data.templates) {
    const m = JSON.parse(readFileSync(`${dir}manifests/${t.id}.json`, 'utf8')) as Manifest
    assert.equal(m.checkHash, t.checkHash)
    for (const x of m.vectors) {
      const { verdict: v } = await runCheck(engine, { check: checks.get(m.checkHash)!, params: unhex(x.paramsHex), artifact: unhex(x.artifactHex), seed: x.seedHex, fuelLimit: x.fuelLimit })
      assert.deepEqual({ status: v.status === 'pass' ? 1 : 2, reason: v.reason, score: v.score, units: v.units, outputHash: v.outputHash, digest: v.digest }, x.expect, `${t.id}: ${x.name}`)
      n++
    }
  }
  assert.ok(n >= 30)
})

test('every sample gives its verdict, and a pair differs by one character', async () => {
  const distance = (a: string, b: string) => { let i = 0, j = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; while (j < a.length - i && j < b.length - i && a.at(-1 - j) === b.at(-1 - j)) j++; return Math.max(a.length, b.length) - i - j }
  for (const t of data.templates) for (const [i, s] of t.samples.entries()) {
    assert.equal((await run(t.id, s.values, s.artifactText)).status, s.expect, `${t.id}: ${s.label}`)
    if (i % 2) assert.equal(distance(t.samples[i - 1]!.artifactText, s.artifactText), 1, `${t.id}: ${s.label}`)
    if (i < 2 && t.id !== 'list.sorted') assert.ok(!s.artifactText.includes('\n'))
  }
})

const two = { placeholders: '{name} {count}' }
table('text.placeholders', [
  [two, 'Bonjour {name}, il reste {count} places', '✓ Both placeholders kept'],
  [two, '{count}{name}{count}', '✓ Both placeholders kept'],
  [two, 'Bonjour {name}', '{count} is missing'],
  [two, '', '{name} is missing'],
  [two, '{name} {count} {user}', '{user} is not a known placeholder'],
  [two, '{name} {count} {}', '{} is not a known placeholder'],
  [two, '{name} {count} {name }', '{name } is not a known placeholder'],
  [two, '{name} {count} { open\nand } closed', '✓ Both placeholders kept'],
  [two, '{name} {count} {{name}', '{{name} is not a known placeholder'],
  [two, '{name} {count} } {', '✓ Both placeholders kept'],
  [{ placeholders: '%s %d {0}' }, '%d of %s {0}', '✓ 3 placeholders kept'],
  [{ placeholders: ' {a} ' }, 'x{a}y', '✓ 1 placeholder kept'],
  [{ placeholders: 'aab ab b' }, 'aaab', '✓ 3 placeholders kept'],
  [{ placeholders: 'abcd bc' }, 'abce', 'abcd is missing'],
  [{ placeholders: 'abcd bcx' }, 'abcx abcd', '✓ Both placeholders kept'],
  [{ placeholders: '{größe} {🙂}' }, '{🙂} {größe}', '✓ Both placeholders kept'],
  [{ placeholders: `{${'x'.repeat(80)}}` }, 'none', `{${'x'.repeat(63)}… is missing`],
])

const sum = (total: string, column?: string) => ({ total, ...(column !== undefined && { column }) })
table('table.sums', [
  [sum('1840'), '420 + 615 + 130 + 675', '✓ Rows add up to 1,840', '1840'],
  [sum('1840'), '420 + 616 + 130 + 675', 'Rows add up to 1,841', '1841'],
  [sum('1840', ''), '\r\n 420\r\n615\r\n\r\n130+675\r\n', '✓ Rows add up to 1,840'],
  [sum('6'), '1\n2\nthree', 'Row 3 is not a whole number'],
  [sum('6'), '1\n2.5', 'Row 2 is not a whole number'],
  [sum('6'), '1\n- 5', 'Row 2 is not a whole number'],
  [sum('6'), '1 2', 'Row 1 is not a whole number'],
  [sum('6'), '-', 'Row 1 is not a whole number'],
  [sum('6'), '1,000', 'Row 1 is not a whole number'],
  [sum('6'), '', 'There are no rows'],
  [sum('6'), ' + \n + ', 'There are no rows'],
  [sum('0'), '-5\n5', '✓ Rows add up to 0', '0'],
  [sum('-1840'), '-1000\n-840', '✓ Rows add up to -1,840', (2n ** 64n - 1840n).toString()],
  [sum(`1${'0'.repeat(30)}`), `${'9'.repeat(30)}\n1`, `✓ Rows add up to 1${',000'.repeat(10)}`],
  [sum('1'), '1'.repeat(31), 'Row 1 is not a whole number'],
  [sum('9'.repeat(60)), '1', 'Rows add up to 1'],
  [sum('0001840'), '1840', '✓ Rows add up to 1,840'],
  [sum('3', 'amount'), 'item,amount\na,1\nb,2', '✓ Rows add up to 3'],
  [sum('3', 'amount'), '"amount"\n1\n"2"', '✓ Rows add up to 3'],
  [sum('3', 'amount'), ' item , amount \r\n a , 1 \r\n\r\n b , 2 \r\n', '✓ Rows add up to 3'],
  [sum('3', 'a "b", c'), '"a ""b"", c",x\n1,\n2', '✓ Rows add up to 3'],
  [sum('3', 'amount'), 'item,amount\n"a, b",1\nc,x', 'Row 2 is not a whole number'],
  [sum('3', 'amount'), 'item,amount\na', 'Row 1 is not a whole number'],
  [sum('3', 'amount'), 'item,amount\na,', 'Row 1 is not a whole number'],
  [sum('3', 'amount'), 'item,amount\n"a,3', 'Row 1 is not a whole number'],
  [sum('3', 'amount'), 'item,amount\n"a" b,3', 'Row 1 is not a whole number'],
  [sum('3', 'amount'), 'item,Amount\na,3', 'There is no column named amount'],
  [sum('3', 'amount'), 'amount', 'There are no rows'],
  [sum('3', 'amount'), '', 'There are no rows'],
])

const fields = (s: string) => ({ fields: s }), deep = (n: number) => `{"a":${'['.repeat(n - 1)}${']'.repeat(n - 1)}}`
table('json.schema', [
  [fields('id:text due:date total:number'), '{"id":"A-91","due":"2026-03-31","total":1840}', '✓ id, due and total all fit'],
  [fields('id:text due:date'), '{"id":"A-91","due":"2026-03-31","more":[{"x":null}]}', '✓ id and due all fit'],
  [fields('id:text'), ' {"id" : "a"}\n', '✓ id fits'],
  [fields('id:text due:date total:number'), '{"id":"A-91","due":"2026-3-31","total":1840}', 'due must be a date'],
  [fields('id:text total:number'), '{"id":"A-91"}', 'total is missing'],
  [fields('id:text'), '{"id":""}', 'id must be text'],
  [fields('id:text'), '{"id":1}', 'id must be text'],
  [fields('id:text'), '{"id":null}', 'id must be text'],
  [fields('n:number'), '{"n":-1.5e+3}', '✓ n fits'],
  [fields('n:number'), '{"n":"1"}', 'n must be a number'],
  [fields('n:integer'), '{"n":-0}', '✓ n fits'],
  [fields('n:integer'), `{"n":${'9'.repeat(100)}}`, '✓ n fits'],
  [fields('n:integer'), '{"n":1.0}', 'n must be an integer'],
  [fields('n:integer'), '{"n":1e2}', 'n must be an integer'],
  [fields('b:boolean'), '{"b":false}', '✓ b fits'],
  [fields('b:boolean'), '{"b":0}', 'b must be a boolean'],
  [fields('d:date'), '{"d":"2024-02-29"}', '✓ d fits'],
  [fields('d:date'), '{"d":"2000-02-29"}', '✓ d fits'],
  [fields('d:date'), '{"d":"1900-02-29"}', 'd must be a date'],
  [fields('d:date'), '{"d":"2026-04-31"}', 'd must be a date'],
  [fields('d:date'), '{"d":"2026-13-01"}', 'd must be a date'],
  [fields('d:date'), '{"d":"2026-00-10"}', 'd must be a date'],
  [fields('d:date'), '{"d":"2026-01-00"}', 'd must be a date'],
  [fields('d:date'), '{"d":"2026-01-01T00:00"}', 'd must be a date'],
  [fields('a:b:text'), '{"a:b":"x"}', '✓ a:b fits'],
  [fields('a:text'), '{"\\u0061":"x\\n\\ud83d\\ude42"}', '✓ a fits'],
  [fields('id:text'), '', 'This is not valid JSON'],
  [fields('id:text'), '{"id":"a",}', 'This is not valid JSON'],
  [fields('id:text'), '{"id":"a"} x', 'This is not valid JSON'],
  [fields('id:text'), '{"id":\'a\'}', 'This is not valid JSON'],
  [fields('id:text'), '{"id":"a\nb"}', 'This is not valid JSON'],
  [fields('id:text'), '{"id":"\\ud83d"}', 'This is not valid JSON'],
  [fields('id:text'), '{"id":"\\x41"}', 'This is not valid JSON'],
  [fields('id:text'), '{"id":"open', 'This is not valid JSON'],
  [fields('id:text'), '{"id":"open\\', 'This is not valid JSON'],
  [fields('n:number'), '{"n":01}', 'This is not valid JSON'],
  [fields('n:number'), '{"n":1.}', 'This is not valid JSON'],
  [fields('n:number'), '{"n":+1}', 'This is not valid JSON'],
  [fields('n:number'), '{"n":NaN}', 'This is not valid JSON'],
  [fields('id:text'), '[{"id":"a"}]', 'Expected one object'],
  [fields('id:text'), '"id"', 'Expected one object'],
  [fields('id:text'), '{"id":"a","id":"b"}', 'id is there twice'],
  [fields('id:text'), '{"id":"a","x":[{"k":1,"k":2}]}', 'k is there twice'],
  [fields('id:text'), '{"id":"a","x":{"id":1},"y":{"id":2}}', '✓ id fits'],
  [fields('a:text'), deep(33), 'This is nested more than 32 deep'],
  [fields('a:text'), deep(32), 'a must be text'],
])

table('text.lines', [
  [{ maxLen: '42' }, 'Open the board, then pick a job you can do', '✓ 1 line, longest 42', '42'],
  [{ maxLen: '42' }, 'Short\nOpen the board, then pick a job you can do.', 'Line 2 has 43 characters', '43'],
  [{ maxLen: '38' }, `a\r\n\r\n  ${'b'.repeat(38)}  \r\nc\n`, '✓ 3 lines, longest 38', '38'],
  [{ maxLen: '3' }, 'one\nthree\nseventeen', 'Line 2 has 5 characters', '9'],
  [{ maxLen: '0' }, 'x', 'Line 1 has 1 character'],
  [{ maxLen: '4' }, '日本語🙂', '✓ 1 line, longest 4'],
  [{ maxLen: '2000' }, 'x'.repeat(1234), '✓ 1 line, longest 1,234'],
  [{ maxLen: '10' }, 'x'.repeat(1234), 'Line 1 has 1,234 characters'],
  [{ maxLen: '42' }, ' \n\t\r\n', 'There are no lines', '0'],
])

table('list.phones', [
  [{ rows: '3' }, '+442079460018\n+12025550143\n+33142685300', '✓ 3 numbers in form'],
  [{ rows: '1' }, '+12345678', '✓ 1 number in form'],
  [{ rows: '1' }, '+123456789012345', '✓ 1 number in form'],
  [{ rows: '1' }, '+1234567', 'Row 1 is not in international form'],
  [{ rows: '1' }, '+1234567890123456', 'Row 1 is not in international form'],
  [{ rows: '1' }, '+02079460018', 'Row 1 is not in international form'],
  [{ rows: '1' }, '+44 2079460018', 'Row 1 is not in international form'],
  [{ rows: '3' }, '+442079460018\n12025550143\n+33142685300', 'Row 2 is not in international form'],
  [{ rows: '3' }, '+442079460018\r\n\r\n+12025550143\r\n', 'Expected 3 rows, found 2'],
  [{ rows: '1200' }, '', 'Expected 1,200 rows, found 0'],
])

table('list.sorted', [
  [{ min: '5' }, 'apple\nfig\npeach\npear\npears', '✓ 5 entries, in order'],
  [{ min: '1' }, 'Zebra\n\napple \r\n', '✓ 2 entries, in order'],
  [{ min: '1' }, 'a', '✓ 1 entry, in order'],
  [{ min: '1' }, 'a\npear\npear', 'pear is there twice'],
  [{ min: '1' }, 'pear\napple', 'apple is out of order'],
  [{ min: '4' }, 'a\nb\nc', 'Only 3 of 4 entries'],
  [{ min: '1' }, '', 'Only 0 of 1 entry'],
  [{ min: '1' }, '\uffee\n\u{1f642}', '✓ 2 entries, in order'],
])

const ROWS = '1=1 2=3 3=6 4=10 100=5050', fit = (rows: string, maxLen = '120') => ({ rows, maxLen }), M = '-9223372036854775808', P = '9223372036854775807'
table('formula.fit', [
  [fit(ROWS, '24'), 'n * (n + 1) / 2', '✓ All 5 rows fit', '9'],
  [fit(ROWS, '24'), ' n*(n+1)/2\r\n', '✓ All 5 rows fit', '9'],
  [fit(ROWS, '9'), 'n\t*\t(n + 1) / 2', '✓ All 5 rows fit'],
  [fit(ROWS, '24'), 'n * (n - 1) / 2', 'n = 1 gives 0, expected 1'],
  [fit(ROWS, '8'), 'n*(n+1)/2', 'The formula has 9 characters, limit 8', '9'],
  [fit('3=1 4=2 5=3 6=4'), '1/(n-3)', 'n = 3 divides by zero'],
  [fit('3=1 4=2 5=3 6=4'), 'n%(n-3)', 'n = 3 divides by zero'],
  [fit('100=1 4=2 5=3 6=4'), 'n*n*n*n*n*n*n*n*n*n', 'n = 100 overflows'],
  [fit(`${M}=1 4=2 5=3 6=4`), '-n', `n = ${M} overflows`],
  [fit(`${M}=1 4=2 5=3 6=4`), 'n/-1', `n = ${M} overflows`],
  [fit(`${M}=1 4=2 5=3 6=4`), 'n%-1', `n = ${M} overflows`],
  [fit(`${M}=1 4=2 5=3 6=4`), 'n-1', `n = ${M} overflows`],
  [fit(`${P}=1 4=2 5=3 6=4`), 'n+1', `n = ${P} overflows`],
  [fit(`${P}=${P} ${M}=${M} 0=0 1=1`), 'n', '✓ All 4 rows fit'],
  [fit('-7=-3 7=3 -6=-3 1=0'), 'n/2', '✓ All 4 rows fit'],
  [fit('-7=-1 7=1 -6=0 9=1'), 'n%2', '✓ All 4 rows fit'],
  [fit('7=1 -7=-1 8=2 -8=-2'), 'n%-3', '✓ All 4 rows fit'],
  [fit('1=-6 2=-5 3=-4 4=-3'), 'n-10+3', '✓ All 4 rows fit'],
  [fit('1=5 2=5 3=5 4=6'), '20/2/2+n/4', '✓ All 4 rows fit'],
  [fit('1=1 2=2 3=3 4=4'), '--n', '✓ All 4 rows fit'],
  [fit('1=1 2=2 3=3 4=4'), `${'('.repeat(32)}n${')'.repeat(32)}`, '✓ All 4 rows fit'],
  [fit('1=1 2=2 3=3 4=4'), `${'('.repeat(33)}n${')'.repeat(33)}`, 'This is not a formula'],
  [fit('1=1 2=2 3=3 4=4'), `${'-'.repeat(33)}n`, 'This is not a formula'],
  [fit('1=1 2=2 3=3 4=4'), 'n+999999999999999999-999999999999999999', '✓ All 4 rows fit'],
  [fit('1=1 2=2 3=3 4=4'), 'n+1000000000000000000-1000000000000000000', 'This is not a formula'],
  [fit(ROWS), '', 'This is not a formula'],
  [fit(ROWS), 'n+', 'This is not a formula'],
  [fit(ROWS), '2n', 'This is not a formula'],
  [fit(ROWS), 'n n', 'This is not a formula'],
  [fit(ROWS), '1 2', 'This is not a formula'],
  [fit(ROWS), '(n', 'This is not a formula'],
  [fit(ROWS), 'n)', 'This is not a formula'],
  [fit(ROWS), '+n', 'This is not a formula'],
  [fit(ROWS), '()', 'This is not a formula'],
  [fit(ROWS), 'n * (x + 1)', 'Character 6 is not allowed'],
  [fit(ROWS), '  n = 1', 'Character 3 is not allowed'],
  [fit(ROWS), 'n\u00a0+1', 'Character 2 is not allowed'],
  [fit(ROWS), 'n+1.5', 'Character 4 is not allowed'],
  [fit(ROWS), 'n\n+1', 'Expected one line'],
  [fit(ROWS), 'n\r+1', 'Expected one line'],
])
test('formula.fit refuses rows that mean nothing', async () => {
  const says = async (rows: string) => (await run('formula.fit', utf8(JSON.stringify({ maxLen: '9', rows })), 'n')).outputText
  for (const few of ['', '1=1 2=2 3=3', '1=7 2=7 3=7 4=7']) assert.equal(await says(few), 'The rows are too few to mean anything', few)
  const many = (n: number) => Array.from({ length: n }, (_, i) => `${i}=${i}`).join(' ')
  for (const bad of ['1=1 2=2 3=3 4', '1=1 2=2 3=3 3=4', '1=1 2=2 3=3 0=1 -0=2', '1=1 2=2 3=3 4=x', '1=1 2=2 3=3 4=9223372036854775808', '1=1 2=2 3=3 4=+4', '1=1 2=2 3=3 4=5=6', many(65)]) assert.equal(await says(bad), 'The rows are not valid', bad)
  assert.equal(await says(many(64)), 'All 64 rows fit')
})

test('parameters: the spelling does not matter, nonsense fails every work', async () => {
  const says = async (params: string | Uint8Array) => { const v = await run('table.sums', typeof params === 'string' ? utf8(params) : params, '1840'); return `${v.status} ${v.reason} ${v.outputText}` }
  for (const good of ['{"total":"1840"}', ' { "x" : [ { "total" : "1" } ] , "\\u0074otal" : "1840" , "column" : "" } ', '{"total":1840}', '{"total":"7","total":"1840"}', '{"column":null,"total":" 1840 "}']) assert.equal(await says(good), 'pass 0 Rows add up to 1,840', good)
  for (const bad of ['', '{}', '[]', '{"total":""}', '{"total":"x"}', '{"total":"1840"', 'null', new Uint8Array([255, 1])]) assert.equal(await says(bad), 'fail 1 The parameters are not valid', String(bad))
})

test('work that is not text', async () => {
  for (const t of data.templates.filter((x) => x.id !== 'code.match-reference')) {
    const values = Object.fromEntries(t.fields.filter((f) => f.required).map((f) => [f.key, f.example]))
    assert.equal((await run(t.id, values, new Uint8Array([0x61, 0xff, 0x62]))).outputText, 'The work is not UTF-8 text', t.id)
  }
})

/* ---------- code.match-reference ---------- */

const code = (o: Values = {}) => ({ reference: guest('reference'), cases: '50', maxFuelPercent: '80', inputMin: '1', inputMax: '32', ...o })
const CODE = 'code.match-reference', says = async (o: Values, work: Uint8Array, seed = hashOf('one')) => { const v = await run(CODE, code(o), work, { seed }); return `${v.status} ${v.outputText}` }
/** A guest as text would be: `alloc` gives 1024, `run` is this body. */
function guestOf(body: number[]): Uint8Array {
  const sec = (id: number, ...b: number[]) => [id, b.length, ...b], name = (s: string) => [s.length, ...utf8(s)]
  const code = [0, ...body, 0x0b]
  return Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sec(1, 2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 2, 0x7f, 0x7f, 1, 0x7e), ...sec(3, 2, 0, 1), ...sec(5, 1, 0, 2), ...sec(7, 3, ...name('memory'), 2, 0, ...name('alloc'), 0, 0, ...name('run'), 0, 1), ...sec(10, 2, 5, 0, 0x41, 0x80, 8, 0x0b, code.length, ...code)])
}

test('code.match-reference: a cheaper program with the same answers passes', async () => {
  assert.match(await says({}, guest('cheaper')), /^pass All 50 cases match at 1\d% of the fuel$/)
  assert.match(await says({ generator: guest('generator') }, guest('cheaper')), /^pass All 50 cases match at 1\d% of the fuel$/)
  assert.match(await says({ cases: '1000', inputMin: '0', inputMax: '0' }, guest('cheaper')), / cases match at \d+% of the fuel$|^fail Used \d+% of the reference's fuel, limit 80%$/)
  assert.match(await says({ maxFuelPercent: '10', inputMax: '4' }, guest('cheaper')), /^fail Used [1-9]\d% of the reference's fuel, limit 10%$/)
  assert.match(await says({ cases: '1' }, guest('cheaper')), /^pass The one case matches at \d+% of the fuel$/)
})

test('code.match-reference: the reference itself, a changed byte and wrong answers fail', async () => {
  assert.equal(await says({ maxFuelPercent: '99' }, guest('reference')), "fail Used 100% of the reference's fuel, limit 99%")
  const longer = Uint8Array.from([...guest('reference'), 0, 2, 1, 0x78])
  assert.equal(await says({ maxFuelPercent: '99' }, longer), "fail Used 100% of the reference's fuel, limit 99%")
  assert.equal(await says({}, guest('wrong')), 'fail Case 1 differs')
  const v = await run(CODE, code(), guest('cheaper'), { seed: hashOf('one') }), w = await run(CODE, code(), guest('reference'), { seed: hashOf('one') })
  assert.ok(BigInt(v.score) > 0n && BigInt(v.score) * 5n < BigInt(w.score))
})

test('code.match-reference: how work fails', async () => {
  assert.equal(await says({}, utf8('no module')), 'fail The work is not a valid module')
  assert.equal(await says({}, guestOf([0x00])), 'fail Case 1 trapped')
  assert.equal(await says({}, guestOf([0x03, 0x40, 0x0c, 0, 0x0b, 0x00])), 'fail Case 1 ran out of fuel')
  assert.equal(await says({}, guestOf([0x42, 0x81, 0x80, 4])), 'fail Case 1 returned too much')
  assert.equal(await says({}, guestOf([0x42, 0])), 'fail Case 1 differs')
  assert.equal(await says({ reference: utf8('no module') }, guest('cheaper')), 'fail The reference is not a valid module')
  assert.equal(await says({ generator: utf8('no module') }, guest('cheaper')), 'fail The generator is not a valid module')
  assert.equal(await says({ reference: guestOf([0x00]) }, guest('cheaper')), 'fail The reference failed on case 1')
  assert.equal(await says({ reference: guestOf([0x42, 0x81, 0x80, 4]) }, guest('cheaper')), 'fail The reference failed on case 1')
  assert.equal(await says({ generator: guestOf([0x00]) }, guest('cheaper')), 'fail The generator failed on case 1')
  for (const bad of [{ cases: '0' }, { cases: '10001' }, { maxFuelPercent: '100' }, { maxFuelPercent: '0' }, { inputMin: '33' }, { inputMax: '65537' }, { inputMin: '' }]) assert.equal(await says(bad, guest('cheaper')), 'fail The parameters are not valid', JSON.stringify(bad))
  const p = paramsOf(template(CODE).fields, code()), broken = new TextDecoder().decode(p).replace(base64(guest('reference')), 'AAA')
  assert.equal((await run(CODE, utf8(broken), guest('cheaper'))).outputText, 'The reference is not a valid module')
})

test('code.match-reference: the inputs are the stream the design describes', async () => {
  // The reference gives its input back. The work does too, so a stream that is made here has to match its hash, case by case.
  const echo = guestOf([0x20, 0, 0xad, 0x42, 32, 0x86, 0x20, 1, 0xad, 0x84]), seed = hashOf('stream'), b = unhex(seed)
  let x = new DataView(b.buffer).getBigUint64(0, true)
  const step = () => { x ^= x >> 12n; x = BigInt.asUintN(64, x ^ (x << 25n)); x ^= x >> 27n; return BigInt.asUintN(64, x * 0x2545F4914F6CDD1Dn) }
  const len = Number(5n + step() % 16n), input = new Uint8Array(len); for (let i = 0; i < len; i += 8) { let v = step(); for (let j = i; j < Math.min(len, i + 8); j++) { input[j] = Number(v & 255n); v >>= 8n } }
  // A program that traps unless its input has exactly this length and this first and last byte.
  const same = (at: number, byte: number) => [0x20, 0, 0x2d, 0, at, 0x41, ...(byte < 64 ? [byte] : [byte & 127 | 128, byte >> 7]), 0x47, 0x04, 0x40, 0x00, 0x0b]
  const strict = guestOf([0x20, 1, 0x41, len, 0x47, 0x04, 0x40, 0x00, 0x0b, ...same(0, input[0]!), ...same(len >> 1, input[len >> 1]!), ...same(len - 1, input[len - 1]!), 0x20, 0, 0xad, 0x42, 32, 0x86, 0x20, 1, 0xad, 0x84])
  const v = await run(CODE, code({ reference: echo, cases: '1', inputMin: '5', inputMax: '20' }), strict, { seed })
  assert.match(v.outputText!, /^Used \d+% of the reference's fuel/)
  assert.equal((await run(CODE, code({ reference: echo, cases: '1', inputMin: '5', inputMax: '20' }), strict, { seed: hashOf('other') })).outputText, 'Case 1 trapped')
})

test('the trial of a reference sets the fuel limit or refuses', async () => {
  const check = checks.get(template(CODE).checkHash)!, t = template(CODE), go = (o: Values, maxFuel = '20000000000') => { const v = code(o); return tryReference(engine, { check, params: paramsOf(t.fields, v), reference: v.reference as Uint8Array, maxFuel }) }
  const good = await go({}); assert.ok(good.ok)
  const limit = BigInt(good.fuelLimit); assert.ok(limit > 10_000_000n && limit < 2_000_000_000n, good.fuelLimit)
  for (const seed of ['a', 'b', 'c', 'd']) assert.equal((await run(CODE, code(), guest('cheaper'), { seed: hashOf(seed), fuel: limit })).status, 'pass')
  assert.deepEqual(await go({ reference: guestOf([0x00]) }), { ok: false, text: 'The reference failed on case 1' })
  assert.deepEqual(await go({ generator: guestOf([0x00]) }), { ok: false, text: 'The generator failed on case 1' })
  assert.equal((await go({ cases: '10000', inputMin: '60000', inputMax: '65536' }, '100000000')).ok, false)
})

/* ---------- the dearest work ---------- */

test('the dearest work of each template stays inside the limit of its manifest', async (t) => {
  const max = 262_144, fill = (s: string, n = max) => s.repeat(Math.ceil(n / s.length)).slice(0, n), dear: Record<string, [Values, string][]> = {
    'text.placeholders': [[two, fill('{name}{count}')], [{ placeholders: fill('{a', 1000) }, fill('{a')], [{ placeholders: Array.from({ length: 200 }, (_, i) => `{${i}}`).join(' ') }, fill(Array.from({ length: 200 }, (_, i) => `{${i}}`).join(''))], [{ placeholders: fill('é', 1000) }, fill('é', max / 2)]],
    'table.sums': [[sum('1'), fill('1+')], [sum('1'), fill(`${'9'.repeat(30)}+`)], [sum('1', 'z'), `a,z\n${fill('"",1\n', max - 4)}`], [sum('1', 'z'), `${fill(',', max / 2)}z\n${fill(',', max / 2 - 2)}`], [sum('1', '"'), `${fill('""""""",', max - 6)}\n1`]],
    'json.schema': [[fields('a:text'), `{"a":"x","b":[${fill('1,', max - 20)}1]}`], [fields('a:text'), `{"a":"x"${Array.from({ length: 22_000 }, (_, i) => `,"_${i.toString(36)}":0`).join('')}}`], [fields('a:text'), `{"a":"${fill('\\u00e9', max - 10)}"}`], [fields(Array.from({ length: 140 }, (_, i) => `${i}:date`).join(' ')), `{${Array.from({ length: 140 }, (_, i) => `"${i}":"2024-02-29"`).join(',')},"z":[${fill('{},', max - 4000)}{}]}`]],
    'text.lines': [[{ maxLen: '1000000' }, fill('x')], [{ maxLen: '5' }, fill('x\n')], [{ maxLen: '5' }, fill('\u3000x\u3000\n', max / 4)], [{ maxLen: '1000000' }, fill('🙂', max / 2)]],
    'list.phones': [[{ rows: '27594' }, fill('+12345678\n')], [{ rows: '1' }, fill(' \n')]],
    'list.sorted': [[{ min: '1' }, Array.from({ length: 52_000 }, (_, i) => String.fromCharCode(...[i >> 12, i >> 8, i >> 4, i].map((x) => 97 + (x & 15)))).join('\n')], [{ min: '1' }, Array.from({ length: 500 }, (_, i) => 'x'.repeat(250 + i)).join('\n').slice(0, max)]],
    'formula.fit': [[fit(Array.from({ length: 64 }, (_, i) => `${i + 1}=${i + 1}`).join(' ')), `n${'%99999'.repeat(19)}+0-0`], [fit(ROWS), fill('n+', 4095) + 'n'], [fit(Array.from({ length: 64 }, (_, i) => `-90000000000000000${i + 10}=${i}`).join(' ')), 'n']],
  }
  for (const [id, list] of Object.entries(dear)) {
    let most = 0n
    for (const [values, work] of list) {
      const v = await run(id, values, work, { fuel: 1n << 40n }); assert.ok(utf8(work).length <= template(id).artifact.maxLen, id); assert.ok(v.reason <= 1, `${id}: ${v.reasonId}`)
      if (process.env.SHOW_UNITS) t.diagnostic(`${id} ${work.slice(0, 12).replaceAll('\n', '|')} ${v.units} ${v.outputText}`)
      if (BigInt(v.units) > most) most = BigInt(v.units)
    }
    t.diagnostic(`${id}: ${most} of ${template(id).fuelLimit}`)
    if (!process.env.SHOW_UNITS) assert.ok(most * 2n < BigInt(template(id).fuelLimit), `${id} uses ${most}`)
  }
})
