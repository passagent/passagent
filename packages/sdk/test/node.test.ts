import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { base58, isAddress } from '../src/bytes.ts'
import { fileStore, readKeypair } from '../src/node.ts'
import type { Pending } from '../src/client.ts'

const dir = mkdtempSync(join(tmpdir(), 'node-')); after(() => rmSync(dir, { recursive: true, force: true }))
async function key(): Promise<Uint8Array> { const p = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair, k = new Uint8Array(64); k.set(new Uint8Array(await crypto.subtle.exportKey('pkcs8', p.privateKey)).slice(-32)); k.set(new Uint8Array(await crypto.subtle.exportKey('raw', p.publicKey)), 32); return k }

test('a key is read from a file, from its numbers and from base58, and is the same key', async () => {
  const k = await key(), f = join(dir, 'k.json'); writeFileSync(f, JSON.stringify([...k])); const who = [await readKeypair(f), await readKeypair(JSON.stringify([...k])), await readKeypair(base58(k))].map((s) => s.address)
  assert.equal(new Set(who).size, 1); assert.ok(isAddress(who[0]!)); assert.equal(who[0], base58(k.slice(32)))
})
test('a broken key says so without showing itself', async () => {
  const k = await key(); k[40]! ^= 1
  for (const bad of ['', join(dir, 'none.json'), '[1,2,3]', '[1,2', JSON.stringify([...k])]) await assert.rejects(readKeypair(bad), (e: Error) => !e.message.includes('1,2') && !e.message.includes(String([...k])))
})
test('unfinished work survives, only for its owner, and goes away when it is shown', async () => {
  const at = join(dir, 'pending'), a = fileStore(at), p = { id: 'x:1', owner: 'me', salt: 'ab' } as unknown as Pending; assert.deepEqual(await a.list(), []); await a.put(p); await a.put({ ...p, seq: 2 }); assert.deepEqual(await fileStore(at).list(), [{ ...p, seq: 2 }])
  assert.equal(statSync(join(at, readdirSync(at)[0]!)).mode & 0o077, 0); writeFileSync(join(at, 'half.json'), '{"id"'); assert.equal((await a.list()).length, 1); await a.remove('x:1'); assert.equal((await a.list()).length, 0)
})
