/** The package as a whole: `createClient` and the pieces it is made of. */
import { Client, type ClientOptions } from './client.ts'
import { offlineReads } from './offline.ts'
import { createRpc } from './rpc.ts'
import type { Address, Hex32 } from './types.ts'
import type { RegistryData } from './view.ts'

export interface CreateOptions extends Omit<ClientOptions, 'offline'> {
  /** Without a server: what the job types and templates are. A server brings its own. */
  registry?: RegistryData | undefined
  /** Without a server: where engine.wasm is. */
  engine?: { id: Hex32; url: string } | undefined
  /** Without a server: the pool new jobs use. */
  defaultPool?: Address | undefined
}
/**
 * `apiBase` alone: everything goes through that server. `rpcUrl` alone: a node is enough to read, to sign and to follow a job, and files come from `blobMirrors`.
 * Both: the server is asked first, and when it does not answer the node is.
 */
export function createClient(o: CreateOptions): Client {
  const { registry, engine, defaultPool, ...rest } = o
  return new Client({ ...rest, ...(o.rpcUrl ? { offline: offlineReads({ rpc: createRpc(o.rpcUrl, { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.patienceMs ? { patienceMs: o.patienceMs } : {}) }), registry, engine, defaultPool, blobMirrors: o.blobMirrors, fetch: o.fetch }) } : {}) })
}

export { Client, memoryStore, type ClientOptions, type Pending, type PendingStore, type Run, type SubmitOptions } from './client.ts'
export { Fail } from './fail.ts'
export { keySigner } from './tx.ts'
export type { Signer } from './send.ts'
export { loadEngine, runCheck, EngineError, reasonId, type Engine, type RunInput, type RunOptions, type RunResult } from './engine.ts'
export { registerEncoder, encoderOf, fieldErrors, fillRule, Invalid, type Encoder, type Encoded, type EncodeContext, type Values } from './encoders.ts'
export { encodeParams } from './draft.ts'
export { commitment, digestOf, inputHash, seedOf } from './hash.ts'
export { base58, base64, hashOf, hex, unbase64, unhex } from './bytes.ts'
export * as programs from './programs.ts'
export * as instructions from './ix.ts'
export type * from './types.ts'
