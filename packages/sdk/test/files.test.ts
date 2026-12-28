// Files on their way from the server: what is asked again, in which form, and what is said when nothing arrives.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Api } from '../src/api.ts'
import { hashOf, packed, unpack, utf8 } from '../src/bytes.ts'
import { loadEngine } from '../src/engine.ts'
import type { Fail } from '../src/fail.ts'

const bytes = Uint8Array.from({ length: 5000 }, (_, i) => i * 7), hash = hashOf(bytes)
/** A server of which each answer is given by hand. `asked` keeps the addresses without the hash. */
const api = (answers: (string | (() => Response))[], mirrors: string[] = []) => {
  const asked: string[] = [], ask = (async (u: string) => { asked.push(u.replace(hash, 'x')); const a = answers[Math.min(asked.length, answers.length) - 1]!; if (typeof a === 'string') throw new TypeError(a); return a() }) as unknown as typeof fetch
  return { asked, api: new Api('http://a/api', ask, mirrors) }
}
const raw = () => new Response(bytes), json = () => Response.json(packed(hash, bytes)), page = () => new Response('<html>blocked by policy</html>'), none = () => new Response('', { status: 404 })
const X = 'http://a/api/v1/blobs/x'

test('a file that arrives is asked for once', async () => {
  const s = api([raw]); assert.deepEqual(await s.api.blob(hash), bytes); assert.deepEqual(s.asked, [X])
})
test('a file that is held back comes packed into JSON', async () => {
  for (const held of ['Failed to fetch', page, () => new Response('', { status: 403 }), () => new Response(bytes.subarray(0, 100))]) {
    const s = api([held, json]); assert.deepEqual(await s.api.blob(hash), bytes); assert.deepEqual(s.asked, [X, `${X}?as=json`])
  }
  // A server from before this form gives the file itself.
  const old = api(['Failed to fetch', raw]); assert.deepEqual(await old.api.blob(hash), bytes)
  // The limit is on the file, not on what it is packed into.
  const tight = api([page, json]); assert.deepEqual(await tight.api.blob(hash, { max: bytes.length }), bytes)
})
test('a busy server is given the time it asks for', async () => {
  const s = api([() => new Response('', { status: 429, headers: { 'retry-after': '1' } }), raw]), began = performance.now()
  assert.deepEqual(await s.api.blob(hash), bytes); assert.ok(performance.now() - began >= 990)
})
test('what never arrives is told apart from what is not there', async () => {
  const lost = api(['Failed to fetch']); await assert.rejects(lost.api.blob(hash), (e: Fail) => e.code === 'blob_missing' && /did not arrive/.test(e.message)); assert.equal(lost.asked.length, 3)
  const gone = api([none]); await assert.rejects(gone.api.blob(hash), (e: Fail) => e.code === 'blob_missing' && !/arrive/.test(e.message)); assert.equal(gone.asked.length, 1)
  const other = api([page]); await assert.rejects(other.api.blob(hash), { code: 'hash_mismatch' })
  const large = api([raw]); await assert.rejects(large.api.blob(hash, { max: 100 }), { code: 'blob_too_large' }); assert.equal(large.asked.length, 1)
  const wrong = api([page, () => Response.json(packed(hash, utf8('another file')))]); await assert.rejects(wrong.api.blob(hash), { code: 'hash_mismatch' })
  const next = api([none, raw], ['http://b']); assert.deepEqual(await next.api.blob(hash), bytes); assert.deepEqual(next.asked, [X, 'http://b/v1/blobs/x'])
})
test('stopping counts while waiting for another try', async () => {
  const stop = new AbortController(), s = api(['Failed to fetch']); setTimeout(() => stop.abort(), 20)
  await assert.rejects(s.api.blob(hash, { signal: stop.signal }), { code: 'aborted' }); assert.equal(s.asked.length, 1)
})
test('only a packed file is taken for one', () => {
  for (const b of ['', 'null', '[]', '{"base64":1}', '{"base64":"%"}', '<html>']) assert.equal(unpack(utf8(b)), null)
})

test('the engine comes packed too, and still has to be the right one', async (t) => {
  // The smallest module there is.
  const module = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0), id = hashOf(module), asked: string[] = []; let answer = (_: string): Response => page()
  t.mock.method(globalThis, 'fetch', async (u: string) => { asked.push(u.replace(id, 'x')); return answer(u) })
  answer = (u) => (u.endsWith('.json') ? Response.json(packed(id, module)) : page()); assert.equal((await loadEngine(`http://a/engine/${id}.wasm`, id)).id, id); assert.deepEqual(asked, ['http://a/engine/x.wasm', 'http://a/engine/x.json'])
  const no = '11'.repeat(32); answer = page; await assert.rejects(loadEngine(`http://a/engine/${no}.wasm`, no), { code: 'hash_mismatch' })
  answer = () => new Response('', { status: 503 }); await assert.rejects(loadEngine(`http://a/engine/${no}.wasm`, no), { code: 'engine_unavailable' })
})
