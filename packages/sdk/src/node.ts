/** What programs on somebody's own machine share: a key file, the settings from the environment, and unfinished work kept on disk. Not for browsers. */
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hashOf, unbase58 } from './bytes.ts'
import type { Client, Pending, PendingStore } from './client.ts'
import { createClient, type CreateOptions } from './index.ts'
import type { Signer } from './send.ts'
import { keySigner } from './tx.ts'

/** A key as the Solana tools write it (64 numbers), as base58, or the path of a file with one of the two. */
export async function readKeypair(value: string): Promise<Signer> {
  let t = value.trim(); if (!t) throw new Error('KEYPAIR is not set')
  if (!t.startsWith('[') && !/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(t)) { const path = t.replace(/^~(?=\/)/, homedir()); try { t = readFileSync(path, 'utf8').trim() } catch { throw new Error(`there is no key file at ${path}`) } }
  // whatever is wrong with it, the text of the key never goes into a message
  let bytes: Uint8Array
  try { bytes = t.startsWith('[') ? Uint8Array.from(JSON.parse(t) as number[]) : unbase58(t) } catch { throw new Error('the key file cannot be read') }
  if (bytes.length !== 64) throw new Error('the key file does not hold a key of 64 bytes')
  try { return await keySigner(bytes) } catch { throw new Error('the key file does not hold a valid key') }
}

/** Where unfinished work is kept: JOBS_HOME, or ~/.jobs-cli. */
export const home = (env: NodeJS.ProcessEnv = process.env) => env.JOBS_HOME || join(homedir(), '.jobs-cli')
/** One file per commit that has not been shown. The salt in it is worth the deposit, so only the owner of the files can read it. */
export function fileStore(dir = join(home(), 'pending')): PendingStore {
  const file = (id: string) => join(dir, `${hashOf(id).slice(0, 32)}.json`)
  return {
    async list() { const out: Pending[] = []; for (const n of await readdir(dir).catch(() => [])) if (n.endsWith('.json')) try { out.push(JSON.parse(await readFile(join(dir, n), 'utf8')) as Pending) } catch { /* half a file */ } return out },
    async put(p) { await mkdir(dir, { recursive: true, mode: 0o700 }); const f = file(p.id); await writeFile(`${f}.new`, JSON.stringify(p), { mode: 0o600, flush: true }); await rename(`${f}.new`, f) },
    async remove(id) { await rm(file(id), { force: true }) },
  }
}

const base = (u: string) => u.replace(/\/+$/, '')
/** The site a packed copy comes from, filled in by tools/pack.ts. Run from the source there is none. */
declare const PACKED_API: string
const packedApi = typeof PACKED_API === 'string' ? PACKED_API : ''
/** RPC_URL (or SOLANA_RPC_URL) and API_BASE. With both, the server is asked first. With neither, a packed copy asks the site it came from. */
export function clientOf(env: NodeJS.ProcessEnv = process.env, more: Partial<CreateOptions> = {}): Client {
  const rpc = (env.RPC_URL || env.SOLANA_RPC_URL || '').split(',').map((x) => x.trim()).filter(Boolean), api = env.API_BASE?.trim() || (rpc.length && env.API_BASE !== undefined ? '' : packedApi)
  if (!rpc.length && !api) throw new Error('set API_BASE (the address of the site, ending in /api), RPC_URL (a Solana node), or both')
  return createClient({ ...(rpc.length ? { rpcUrl: rpc } : {}), ...(api ? { apiBase: base(api), blobMirrors: [] } : {}), store: fileStore(), ...more })
}
export const signerFrom = (env: NodeJS.ProcessEnv = process.env): Promise<Signer> => { const k = env.KEYPAIR || env.RUNNER_KEYPAIR; if (!k) throw new Error('set KEYPAIR to the path of a key file'); return readKeypair(k) }

/** What is worth knowing before a deposit goes down. */
export async function beforeSubmit(client: Client, jobId: string, me: string, artifact: Uint8Array) {
  const d = await client.getJob(jobId); if (!d) throw new Error('there is no job at this address')
  const live = d.submissions.filter((s) => s.state === 'committed' || s.state === 'revealed'), state = !!d.job.check.state
  return { job: d.job, state, /** Work that is judged before anything new. */ ahead: live.length, /** Unsettled work of this address on the job. */ mine: live.filter((s) => s.worker === me).length, outcome: state ? null : await client.runCheck({ check: { jobId }, artifact }) }
}
