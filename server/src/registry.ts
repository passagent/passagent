// What this front end lists: the folder /registry, put together by tools/build-checks.ts and compared with its hashes by the SDK. Checks and manifests
// are files that jobs refer to as well, so they go into the store.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readRegistry as read } from 'escrow-sdk/registry'
import type { Hex32 } from 'escrow-sdk/types'
import type { RegistryData } from 'escrow-sdk/view'

export interface Engine { id: Hex32; version: string; body: Buffer }
export interface Files { data: RegistryData; engine: Engine; blobs: Uint8Array[] }
/** Throws when something is missing or does not fit: a server without it must not take over. */
export function readRegistry(dir: string, repoUrl: string | null = null, commit: string | null = null): Files {
  const { data, engine, checks } = read(dir, { sourceBase: repoUrl && `${repoUrl.replace(/\/+$/, '')}/tree/${commit ?? 'main'}` }), manifests = join(dir, 'manifests')
  return { data, engine: { id: engine.id, version: '1', body: Buffer.from(engine.bytes) }, blobs: [...checks.values(), ...(existsSync(manifests) ? readdirSync(manifests).filter((n) => n.endsWith('.json')).map((n) => new Uint8Array(readFileSync(join(manifests, n)))) : [])] }
}
