import assert from 'node:assert/strict'
import { test } from 'node:test'
import { base64, EMPTY_HASH, hashOf, hex, text, unhex, utf8 } from '../src/bytes.ts'
import { conditionOf, cutAddress, encoderOf, fieldErrors, fillRule, formulaRows, Invalid, paramsOf, readParams, registerEncoder, ruleText, type EncodeContext, type Values } from '../src/encoders.ts'
import { packReplayCheck, packStateCheck, readReplayCheck, readStateCheck, type StateCondition } from '../src/layout.ts'
import { REPLAY_VERIFIER, STATE_VERIFIER } from '../src/programs.ts'
import { parseRegistry, readRegistry, registryProblems, sourcePath } from '../src/registry.ts'
import type { FieldSpec } from '../src/types.ts'

const { data, checks, engine } = readRegistry(new URL('../../../registry/', import.meta.url).pathname)
const type = (id: string) => data.jobTypes.find((t) => t.id === id)!
const context = (id: string, more: Partial<EncodeContext> = {}): EncodeContext => ({ fields: type(id).fields, template: data.templates.find((t) => t.id === type(id).templateId) ?? null, ...more })
const encode = (id: string, values: Values, more: Partial<EncodeContext> = {}) => encoderOf(type(id).encoder)!.encode(values, context(id, more))
/** The field errors of a draft as "key: text". */
const errors = (id: string, values: Values, more?: Partial<EncodeContext>): string[] => { try { encode(id, values, more); return [] } catch (e) { assert.ok(e instanceof Invalid, String(e)); return e.fieldErrors.map((x) => `${x.key}: ${x.text}`) } }
const ACCOUNT = 'EQBrS5Nnabg1sVFV5kT1jqaQqpgi963WBKezCuESjtcD', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])
const state = (values: Values) => encode('chain.condition', { target: ACCOUNT, ...values })
const sentence = (values: Values) => encoderOf('state-v1')!.describe(state(values).checkData!)

/* ---------- conditions on an account ---------- */

test('a condition reads as DESIGN.md section 12 writes it', () => {
  const rows: [Values, string][] = [
    [{ mode: 'lamports', op: 'ge', value: '1000000000' }, 'EQBr…jtcD holds at least 1 SOL'],
    [{ mode: 'lamports', op: 'le', value: '1500000000' }, 'EQBr…jtcD holds at most 1.5 SOL'],
    [{ mode: 'lamports', op: 'eq', value: '1' }, 'EQBr…jtcD holds exactly 0.000000001 SOL'],
    [{ mode: 'lamports', op: 'ne', value: '0' }, 'EQBr…jtcD holds anything but 0 SOL'],
    [{ mode: 'lamports', op: 'ge', value: '1234567000000000' }, 'EQBr…jtcD holds at least 1,234,567 SOL'],
    [{ mode: 'lamports', op: 'ge', value: '1000000000', owner: TOKEN }, 'EQBr…jtcD holds at least 1 SOL, owned by Toke…Q5DA'],
    [{ mode: 'data', op: 'ge', offset: '64', value: '1000000' }, 'Bytes 64 to 71 of EQBr…jtcD are at least 1000000'],
    [{ mode: 'data', op: 'le', offset: '64', len: '4', value: '7' }, 'Bytes 64 to 67 of EQBr…jtcD are at most 7'],
    [{ mode: 'data', op: 'eq', offset: '64', value: '0x40420f0000000000', owner: TOKEN }, 'Bytes 64 to 71 of EQBr…jtcD equal 1000000, owned by Toke…Q5DA'],
    [{ mode: 'data', op: 'ne', len: '2', value: '258' }, 'Bytes 0 to 1 of EQBr…jtcD do not equal 258'],
    [{ mode: 'data', op: 'eq', offset: '108', len: '1', value: '1' }, 'Byte 108 of EQBr…jtcD equals 1'],
    [{ mode: 'data', op: 'eq', len: '32', value: `0x${'AB'.repeat(32)}` }, `Bytes 0 to 31 of EQBr…jtcD equal 0x${'ab'.repeat(32)}`],
    [{ mode: 'data', op: 'ge', len: '16', value: '258' }, `Bytes 0 to 15 of EQBr…jtcD are at least 0x0201${'00'.repeat(14)}`],
    [{ mode: 'closed' }, 'EQBr…jtcD is closed'],
  ]
  for (const [values, says] of rows) assert.equal(sentence(values), says)
  assert.equal(cutAddress(TOKEN), 'Toke…Q5DA')
})

test('a condition becomes the 104 bytes the program reads, and comes back', () => {
  const c = state({ mode: 'data', op: 'ge', offset: '64', len: '8', value: '1000000', owner: TOKEN })
  assert.deepEqual(c.checkData, packStateCheck({ target: ACCOUNT, owner: TOKEN, mode: 0, offset: 64, len: 8, op: 2, value: '40420f0000000000' }))
  assert.equal(c.checkData!.length, 104)
  assert.equal(c.checkHash, hashOf(c.checkData!)); assert.equal(c.paramsHash, EMPTY_HASH); assert.equal(c.paramsBytes, null)
  // What comes back describes the same bytes.
  const cases: Values[] = [
    { mode: 'lamports', op: 'ge', value: '18446744073709551615' }, { mode: 'lamports', op: 'ne', value: '5', owner: TOKEN }, { mode: 'closed' },
    ...['1', '2', '4', '8', '16', '32'].flatMap((len) => [{ mode: 'data', op: 'eq', offset: '4294967295', len, value: '200' }, { mode: 'data', op: 'ne', offset: '3', len, value: `0x${'c4'.repeat(Number(len))}` }]),
    { mode: 'data', op: 'le', offset: '0', len: '16', value: ((1n << 128n) - 1n).toString() },
  ]
  for (const x of cases) {
    const { checkData } = state(x), back = encoderOf('state-v1')!.decode(checkData!, null)!
    assert.deepEqual(encode('chain.condition', back).checkData, checkData, JSON.stringify(x))
  }
  // Settings of another mode that are still in the form do not count.
  assert.deepEqual(state({ mode: 'closed', op: 'ge', value: 'x', offset: '-4', owner: 'y' }).checkData, state({ mode: 'closed' }).checkData)
  assert.deepEqual(state({ mode: 'lamports', op: 'ge', value: '5', offset: '9', len: '2' }).checkData, state({ mode: 'lamports', op: 'ge', value: '5' }).checkData)
  // The system program as the owner is what an empty field means on chain.
  assert.equal(readStateCheck(state({ mode: 'lamports', op: 'ge', value: '5', owner: '1'.repeat(32) }).checkData!)!.owner, null)
})

test('a condition that cannot be stored is refused at its field', () => {
  const bad = (values: Values) => errors('chain.condition', { target: ACCOUNT, ...values })
  assert.deepEqual(errors('chain.condition', {}), ['target: Account to look at is missing', 'mode: What counts is missing'])
  assert.deepEqual(errors('chain.condition', { target: 'abc', mode: 'closed' }), ['target: This is not a Solana address'])
  assert.deepEqual(bad({ mode: 'other' }), ['mode: Choose one of the options'])
  assert.deepEqual(bad({ mode: 'lamports' }), ['op: It has to be is missing', 'value: Value is missing'])
  assert.deepEqual(bad({ mode: 'lamports', op: 'ge', value: '1.5' }), ['value: Use a whole number, or 0x and the exact bytes'])
  assert.deepEqual(bad({ mode: 'lamports', op: 'ge', value: '-1' }), ['value: Use a whole number, or 0x and the exact bytes'])
  assert.deepEqual(bad({ mode: 'lamports', op: 'ge', value: '18446744073709551616' }), ['value: This does not fit into 8 bytes'])
  assert.deepEqual(bad({ mode: 'lamports', op: 'ge', value: '0x0100000000000000' }), ['value: At least and at most need a number'])
  assert.deepEqual(bad({ mode: 'data', op: 'eq', len: '1', value: '256' }), ['value: This does not fit into 1 byte'])
  assert.deepEqual(bad({ mode: 'data', op: 'eq', len: '4', value: '0x0102' }), ['value: Exact bytes need 8 characters after 0x'])
  assert.deepEqual(bad({ mode: 'data', op: 'eq', len: '2', value: '0x01zz' }), ['value: Exact bytes need 4 characters after 0x'])
  assert.deepEqual(bad({ mode: 'data', op: 'ge', len: '32', value: '1' }), ['len: At least and at most work up to 16 bytes'])
  assert.deepEqual(bad({ mode: 'data', op: 'eq', len: '3', value: '1' }), ['len: Choose one of the options'])
  assert.deepEqual(bad({ mode: 'data', op: 'eq', offset: '4294967296', value: '1' }), ['offset: Between 0 and 4,294,967,295'])
  assert.throws(() => conditionOf({ target: ACCOUNT, mode: 'closed', extra: 1 }, [{ ...type('chain.condition').fields[0]!, key: 'missing' }]), Invalid)
})

test('bytes that no encoder here writes get no sentence', () => {
  const c: StateCondition = { target: ACCOUNT, owner: null, mode: 0, offset: 0, len: 8, op: 0, value: '00'.repeat(8) }, says = (x: Partial<StateCondition>) => encoderOf('state-v1')!.describe(packStateCheck({ ...c, ...x }))
  assert.equal(says({}), 'Bytes 0 to 7 of EQBr…jtcD equal 0')
  for (const x of [{ mode: 3 }, { op: 4 }, { len: 0 }, { len: 33 }]) assert.equal(says(x), null)
  for (const b of [new Uint8Array(), new Uint8Array(103), new Uint8Array(104)]) { assert.equal(encoderOf('state-v1')!.describe(b), null); assert.equal(encoderOf('state-v1')!.decode(b, null), null) }
})

/* ---------- parameters of a template ---------- */

test('parameters are canonical JSON', () => {
  const field = (key: string, type: string, more: Partial<FieldSpec> = {}): FieldSpec => ({ key, label: key, help: '', type, required: false, maxLen: null, min: null, max: null, options: null, example: null, ...more })
  const fields = [field('b', 'integer'), field('a', 'text'), field('Z', 'textarea'), field('d', 'decimal'), field('f', 'file'), field('j', 'json'), field('h', 'hex', { when: { key: 'a', in: ['yes'] } })]
  const say = (v: Values) => text(paramsOf(fields, v))
  assert.equal(say({ b: ' 0042 ', a: ' x "é" ', Z: 'one\ntwo', d: ' 1.50 ', f: new Uint8Array([1, 2, 255]), j: '{ "k": [1, 2] }', h: 'ab' }), '{"Z":"one\\ntwo","a":" x \\"é\\" ","b":"42","d":"1.50","f":"AQL/","j":{"k":[1,2]}}')
  assert.equal(say({ a: 'yes', h: ' 0xAB ' }), '{"a":"yes","h":"0xAB"}')
  assert.equal(say({ b: '-0', a: '', Z: '   ', f: new Uint8Array(), unknown: 1 }), '{"b":"0"}')
  assert.equal(say({}), '{}')
  assert.equal(say({ b: '123456789012345678901234567890' }), '{"b":"123456789012345678901234567890"}')
  // The order of the form and of the values does not matter.
  assert.deepEqual(paramsOf(fields.toReversed(), { a: 'x', b: '1' }), paramsOf(fields, { b: '1', a: 'x' }))
  for (const [bytes, out] of [['{"a":1}', { a: 1 }], ['[1]', null], ['null', null], ['7', null], ['{', null], ['', null]] as const) assert.deepEqual(readParams(utf8(bytes)), out)
  assert.equal(readParams(new Uint8Array([0x7b, 0xff, 0x7d])), null)
})

test('a template job names its check, its pool and its limit', () => {
  const pool = ACCOUNT, e = encode('ledger.reconcile', { total: '01840' }, { pool, fuelLimit: '200000000' }), t = data.templates.find((x) => x.id === 'table.sums')!
  assert.equal(e.checkHash, t.checkHash); assert.equal(text(e.paramsBytes!), '{"total":"1840"}'); assert.equal(e.paramsHash, hashOf('{"total":"1840"}'))
  assert.deepEqual(e.checkData, packReplayCheck({ pool, fuelLimit: 200_000_000n })); assert.equal(e.checkData!.length, 45); assert.deepEqual(readReplayCheck(e.checkData!), { pool, fuelLimit: 200_000_000n })
  assert.equal(encode('ledger.reconcile', { total: '1' }).checkData, null, 'no pool, no check data')
  assert.equal(encode('ledger.reconcile', { total: '1' }, { pool }).checkData, null, 'no limit, no check data')
  assert.deepEqual(encoderOf('json-canonical-v1')!.decode(e.checkData!, e.paramsBytes), { total: '1840' })
  assert.equal(encoderOf('json-canonical-v1')!.describe(e.checkData!), null)
  assert.throws(() => encode('ledger.reconcile', { total: '1' }, { template: null }), TypeError)
})

test('every example of every form is accepted, and every sample', () => {
  for (const j of data.jobTypes) {
    if (j.id === 'custom' || j.templateId === 'code.match-reference') continue
    const values = Object.fromEntries(j.fields.filter((f) => f.example !== null && (!f.when || f.required)).map((f) => [f.key, f.example]))
    assert.deepEqual(errors(j.id, values), [], j.id)
    for (const s of data.templates.find((t) => t.id === j.templateId)?.samples ?? []) assert.deepEqual(errors(j.id, s.values), [], `${j.id}: ${s.label}`)
  }
})

test('what a form refuses, field by field', () => {
  assert.deepEqual(errors('ledger.reconcile', {}).length, 1)
  assert.match(errors('ledger.reconcile', { total: ' ' })[0]!, /^total: .+ is missing$/)
  assert.deepEqual(errors('ledger.reconcile', { total: '1.5' }), ['total: Use a whole number'])
  assert.deepEqual(errors('ledger.reconcile', { total: 1840 }), ['total: This has to be text'])
  assert.deepEqual(errors('text.localize', { placeholders: 'x'.repeat(1001) }), ['placeholders: 1,000 characters at most'])
  assert.deepEqual(errors('text.localize', { placeholders: 'a\ud800' }), ['placeholders: This text has a broken character in it'])
  assert.deepEqual(errors('data.extract', { fields: 'a:text b' }), ['fields: Every field needs a type, like total:number'])
  assert.deepEqual(errors('data.extract', { fields: 'a:money' }), ['fields: Every field needs a type, like total:number'])
  assert.deepEqual(errors('formula.fit', { maxLen: '40', rows: '1=2 2=3 3=4' }), ['rows: At least 4 rows are needed. There are 3'])
  assert.deepEqual(errors('formula.fit', { maxLen: '40', rows: '1=2' }), ['rows: At least 4 rows are needed. There is 1'])
  assert.deepEqual(errors('formula.fit', { maxLen: '40', rows: '1=2 2=2 3=2 4=2' }), ['rows: Every row has the same output. Add one with another'])
  assert.deepEqual(errors('formula.fit', { maxLen: '40', rows: '1=2 1=3 3=4 5=6' }), ['rows: The input 1 is there twice'])
  // One field that is wrong does not hide what is wrong with another.
  assert.deepEqual(errors('formula.fit', { maxLen: '0', rows: '1=2 2' }), ['maxLen: Between 1 and 120', 'rows: Write each row as input=output in whole numbers, like 3=6. This one is not: 2'])
  assert.deepEqual(errors('formula.fit', { maxLen: '40', rows: '' }), ['rows: Rows the formula has to fit is missing'])
  assert.equal(formulaRows('0=1 -0=2 3=4 5=6'), 'The input 0 is there twice'); assert.equal(formulaRows(Array.from({ length: 65 }, (_, i) => `${i}=${i}`).join(' ')), '64 rows at most. There are 65')
  assert.equal(formulaRows('1=2 2=3 3=4 9223372036854775808=1'), 'This row has a number that is too large: 9223372036854775808=1'); assert.ok(Array.isArray(formulaRows('1=2 2=3 3=4 -9223372036854775808=1')))
  assert.equal(formulaRows(`1=2 2=3 3=4 ${'9'.repeat(40)}=1`), `This row has a number that is too large: ${'9'.repeat(23)}…`)
  assert.deepEqual(formulaRows(' 1=2\n2=-3 3=4 4=5 '), [[1n, 2n], [2n, -3n], [3n, 4n], [4n, 5n]])
  // A field that does not count is not looked at.
  const only: FieldSpec[] = [{ ...type('custom').fields[0]!, key: 'x', type: 'integer', required: true, when: { key: 'y', in: ['1'] } }]
  assert.deepEqual(fieldErrors(only, { x: 'no', y: '2' }), []); assert.equal(fieldErrors(only, { x: 'no', y: '1' }).length, 1)
})

test('the settings of a reference job are looked at before anything is uploaded', () => {
  const good = Object.fromEntries(type('code.optimize').fields.filter((f) => f.example !== null).map((f) => [f.key, f.example])), values: Values = { ...good, reference: wasm }
  assert.deepEqual(errors('code.optimize', values), [])
  assert.deepEqual(errors('code.optimize', { ...values, reference: utf8('text') }), ['reference: This is not a WebAssembly module'])
  assert.deepEqual(errors('code.optimize', { ...values, generator: utf8('text') }), ['generator: This is not a WebAssembly module'])
  assert.deepEqual(errors('code.optimize', { ...values, inputMin: '9', inputMax: '8' }), ['inputMax: This is less than the shortest input'])
  assert.equal(readParams(encode('code.optimize', values).paramsBytes!)!.reference, base64(wasm))
  const limit = type('code.optimize').fields.find((f) => f.key === 'reference')!.maxLen!
  assert.match(errors('code.optimize', { ...values, reference: new Uint8Array(limit + 1) })[0]!, /^reference: The file is larger than /)
})

test('an own check goes in as it is', () => {
  const params = new Uint8Array([9, 8, 7]), e = encode('custom', { params }, { checkBytes: wasm, pool: ACCOUNT, fuelLimit: 5n })
  assert.equal(e.checkHash, hashOf(wasm)); assert.deepEqual(e.paramsBytes, params); assert.equal(e.paramsHash, hashOf(params)); assert.deepEqual(readReplayCheck(e.checkData!), { pool: ACCOUNT, fuelLimit: 5n })
  assert.deepEqual([encode('custom', {}, { checkBytes: wasm }).paramsBytes, encode('custom', { params: new Uint8Array() }, { checkBytes: wasm }).paramsHash], [null, EMPTY_HASH])
  assert.deepEqual(errors('custom', {}), ['checkBytes: The check program is missing'])
  assert.deepEqual(errors('custom', {}, { checkBytes: params }), ['checkBytes: This is not a WebAssembly module'])
  const large = new Uint8Array(1_048_577); large.set(wasm)
  assert.deepEqual(errors('custom', {}, { checkBytes: large }), ['checkBytes: The check program is larger than 1024 KB'])
  assert.deepEqual(encoderOf('raw')!.decode(e.checkData!, params), { params }); assert.deepEqual(encoderOf('raw')!.decode(e.checkData!, null), {})
})

/* ---------- the rule of a job ---------- */

test('the rule of a job', () => {
  const t = data.templates.find((x) => x.id === 'table.sums')!, none = new Uint8Array(), closed = state({ mode: 'closed' }).checkData!
  const rule = (verifier: string, checkData: Uint8Array, template: typeof t | null, params: Values | null) => ruleText({ job: { verifier, checkData }, template, params })
  assert.equal(rule(REPLAY_VERIFIER, none, t, { total: '1840' }), 'Rows add up to 1840')
  assert.equal(rule(REPLAY_VERIFIER, none, null, { total: '1840' }), null, 'a check nobody listed')
  assert.equal(rule(REPLAY_VERIFIER, none, t, null), null, 'parameters that cannot be read')
  assert.equal(rule(STATE_VERIFIER, closed, null, null), 'EQBr…jtcD is closed')
  assert.equal(rule(STATE_VERIFIER, none, null, null), null)
  assert.equal(rule(ACCOUNT, closed, t, { total: '1' }), null, 'a verifier nobody listed')
  // One pass: a value that looks like a key stays a value.
  const f = (key: string, type = 'text') => ({ ...t.fields[0]!, key, type }), two = { rule: '{a} and {b} and {c}', fields: [f('a'), f('b')] }
  assert.equal(fillRule(two, { a: '{b}', b: '$&' }), '{b} and $& and {c}')
  assert.equal(fillRule(two, { a: '', b: { x: 1 } }), '… and {"x":1} and {c}')
  assert.equal(fillRule({ rule: '{a}', fields: [f('a', 'file')] }, { a: 'AAAA' }), '…')
})

test('somebody else can register an encoder', () => {
  assert.equal(encoderOf('mine-v1'), null)
  registerEncoder('mine-v1', { encode: () => ({ checkData: unhex('01'), checkHash: hashOf(unhex('01')), paramsBytes: null, paramsHash: EMPTY_HASH }), describe: (d) => `Byte ${hex(d)}`, decode: () => null, witness: (a) => a.slice(0, 2) })
  const mine = encoderOf('mine-v1')!
  assert.equal(mine.describe(mine.encode({}, { fields: [] }).checkData!), 'Byte 01'); assert.deepEqual(mine.witness!(unhex('010203')), unhex('0102'))
})

/* ---------- the registry ---------- */

test('the registry is whole', () => {
  assert.deepEqual(registryProblems(data), [])
  assert.deepEqual(data.templates.map((t) => t.id), ['formula.fit', 'text.placeholders', 'table.sums', 'json.schema', 'text.lines', 'list.phones', 'list.sorted', 'code.match-reference'])
  assert.deepEqual(data.jobTypes.map((t) => t.id), ['formula.fit', 'text.localize', 'ledger.reconcile', 'data.extract', 'text.subtitle', 'contacts.clean', 'list.merge', 'code.optimize', 'chain.condition', 'custom'])
  assert.deepEqual(data.verifiers.map((v) => [v.name, v.id, v.replay.engineId]), [['state', STATE_VERIFIER, null], ['replay', REPLAY_VERIFIER, engine.id]])
  assert.deepEqual(data.mints.map((m) => [m.symbol, m.decimals]), [['SOL', 9], ['USDC', 6]])
  for (const j of data.jobTypes) {
    assert.ok(encoderOf(j.encoder), j.id)
    const t = data.templates.find((x) => x.id === j.templateId); if (!t) continue
    assert.deepEqual(j.fields, t.fields); assert.equal(j.defaults.fuelLimit, t.fuelLimit); assert.equal(checks.get(t.checkHash)!.length, t.checkLen)
  }
})

test('a registry that is not whole is refused, in words', () => {
  const broken = (change: (r: typeof data) => void) => { const r = structuredClone(data); change(r); return registryProblems(r) }
  assert.deepEqual(broken((r) => { r.mints.shift() }), ['SOL is not among the mints'])
  assert.deepEqual(broken((r) => { r.templates[0]!.checkHash = 'x' }), ['formula.fit has no check'])
  assert.deepEqual(broken((r) => { r.templates[2]!.rule = 'Up to {sum}' }), ['the rule of table.sums names sum, which is not a required field'])
  assert.deepEqual(broken((r) => { r.jobTypes[1]!.templateId = 'x' }), ['text.localize names a template that is not listed'])
  assert.deepEqual(broken((r) => { r.jobTypes.push(r.jobTypes[0]!) }), ['two job types have the same id'])
  assert.deepEqual(broken((r) => { (r as Partial<typeof r>).templates = undefined }), ['there are no templates'])
  for (const x of [null, 1, {}]) assert.throws(() => parseRegistry(x), /^Error: The registry cannot be used: /)
  const linked = parseRegistry(structuredClone(data), { sourceBase: 'https://example.org/r/tree/abc/' })
  assert.equal(linked.templates[2]!.sourceUrl, `https://example.org/r/tree/abc/${sourcePath('table.sums')}`); assert.equal(sourcePath('code.match-reference'), 'checks/code-match-reference')
})
