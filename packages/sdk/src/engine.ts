/**
 * The sandbox: engine.wasm, loaded by hash, and one function that runs a check in it. DESIGN.md section 8.
 * Works in Node, in a page and in a worker. In a page, run it in a worker: a slice keeps its thread busy.
 */
import { hashOf, hex, Reader, text, unhex, unpack } from './bytes.ts'
import { digestOf, inputHash } from './hash.ts'
import type { Hex32, U64, Verdict } from './types.ts'

/** code: 'hash_mismatch' | 'engine_unavailable' | 'engine_failure' | 'aborted', as in ReplayError. */
export class EngineError extends Error {
  code: string
  constructor(code: string, message: string, options?: ErrorOptions) { super(message, options); this.name = 'EngineError'; this.code = code }
}

export interface Engine { id: Hex32; module: WebAssembly.Module }
/** Bytes, or a place to fetch them from. */
export type EngineSource = Uint8Array | ArrayBuffer | string | URL | Response | Promise<Response>

export interface RunInput {
  check: Uint8Array
  /** Left out: no parameters. */
  params?: Uint8Array | undefined
  artifact: Uint8Array
  /** 32 bytes as hex. Left out: 64 zeros. */
  seed?: Hex32 | undefined
  fuelLimit: U64 | bigint
}
export interface RunOptions {
  onProgress?: ((p: { unitsUsed: U64; fuelLimit: U64 }) => void) | undefined
  signal?: AbortSignal | undefined
  /** Units between two pauses. The verdict does not depend on it. */
  sliceUnits?: number | bigint | undefined
}
export interface RunResult { verdict: Verdict; checkHash: Hex32; inputHash: Hex32; engineId: Hex32; output: Uint8Array }

const REASONS: Record<number, string> = { 0: 'ok', 1: 'check_failed', 2: 'out_of_fuel', 3: 'trap', 4: 'bad_abi', 10: 'check_rejected', 20: 'artifact_missing', 21: 'artifact_bad_length', 30: 'condition_false' }
/** The name of a verdict's reason. A number nobody has named yet keeps its number. */
export const reasonId = (reason: number): string => REASONS[reason] ?? `reason_${reason}`

const loaded = new Map<Hex32, Promise<Engine>>()

async function bodyOf(answer: Response | Promise<Response>): Promise<Uint8Array> {
  const res = await answer
  if (!res.ok) throw new Error(`the server answered ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}
/** An address is asked three times. The second time for the same file packed into JSON, `<id>.json`, which filters that hold back programs let through. */
async function read(source: EngineSource, expectedId?: Hex32): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source
  if (source instanceof ArrayBuffer) return new Uint8Array(source)
  if (typeof source !== 'string' && !(source instanceof URL)) return bodyOf(source)
  const url = String(source); let other: Uint8Array | null = null, last: unknown
  for (let k = 0; k < 3; k++) {
    if (k) await new Promise((r) => setTimeout(r, 300 * k))
    try {
      const got = await bodyOf(fetch(k === 1 ? url.replace(/\.wasm$/, '.json') : url)), bytes = (k === 1 && unpack(got)) || got
      if (!expectedId || hashOf(bytes) === expectedId) return bytes
      other = bytes
    } catch (e) { last = e }
  }
  if (other) return other
  throw last
}

/** Loads the engine and checks that it is the one the pool names. A second call with the same id gives the same engine. */
export function loadEngine(source: EngineSource, expectedId?: Hex32): Promise<Engine> {
  const known = expectedId && loaded.get(expectedId)
  if (known) return known
  const load = (async (): Promise<Engine> => {
    const bytes = await read(source, expectedId).catch((e: unknown) => { throw new EngineError('engine_unavailable', 'The engine could not be loaded.', { cause: e }) })
    const id = hashOf(bytes)
    if (expectedId && id !== expectedId) throw new EngineError('hash_mismatch', `The engine file has the hash ${id}, expected ${expectedId}.`)
    const module = await WebAssembly.compile(bytes as BufferSource).catch((e: unknown) => { throw new EngineError('engine_unavailable', 'This host cannot run the engine.', { cause: e }) })
    return { id, module }
  })()
  if (expectedId) {
    loaded.set(expectedId, load)
    load.catch(() => loaded.delete(expectedId))
  }
  return load
}

interface Exports {
  memory: WebAssembly.Memory
  e_alloc(len: number): number
  e_run_begin(check: number, checkLen: number, params: number, paramsLen: number, artifact: number, artifactLen: number, seed: number, fuel: bigint): number
  e_run_step(handle: number, maxUnits: bigint): number
  e_run_used(handle: number): bigint
  e_run_result(handle: number): number
}

/** Lets the host do what is waiting, a click on stop for example. */
const pause = () => new Promise<void>((done) => {
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { port1.close(); done() }
  port2.postMessage(0)
})

/** Runs a check to its verdict. Rejects with EngineError when there is none: stopped, or the host failed. Every run gets its own instance. */
export async function runCheck(engine: Engine, input: RunInput, opts: RunOptions = {}): Promise<RunResult> {
  const { signal, onProgress } = opts, params = input.params ?? new Uint8Array(), seed = unhex(input.seed ?? '00'.repeat(32))
  const limit = BigInt(input.fuelLimit), slice = BigInt(opts.sliceUnits ?? 10_000_000)
  if (seed.length !== 32) throw new TypeError('the seed has to be 32 bytes')
  if (limit < 0n || limit >= 1n << 64n) throw new RangeError('the fuel limit has to fit 64 bits')
  if (slice < 1n) throw new RangeError('a slice has to be at least one unit')
  const stopIfAborted = () => { if (signal?.aborted) throw new EngineError('aborted', 'The run was stopped.') }
  stopIfAborted()
  try {
    const x = (await WebAssembly.instantiate(engine.module, {})).exports as unknown as Exports
    const put = (b: Uint8Array) => { const at = x.e_alloc(b.length) >>> 0; new Uint8Array(x.memory.buffer).set(b, at); return at }
    const handle = x.e_run_begin(put(input.check), input.check.length, put(params), params.length, put(input.artifact), input.artifact.length, put(seed), limit)
    const report = () => onProgress?.({ unitsUsed: BigInt.asUintN(64, x.e_run_used(handle)).toString(), fuelLimit: limit.toString() })
    while (!x.e_run_step(handle, slice)) {
      report()
      await pause()
      stopIfAborted()
    }
    report()
    const r = new Reader(new Uint8Array(x.memory.buffer), x.e_run_result(handle) >>> 0)
    const status = r.u8(), reason = r.skip(1).u16(), score = r.u64(), units = r.u64(), len = r.u32(), digest = r.h32(), output = r.take(len)
    const checkHash = hashOf(input.check), inHash = inputHash(hashOf(params), hashOf(input.artifact), hex(seed)), outputHash = hashOf(output)
    if (digestOf(checkHash, inHash, { status, reason, score, units, outputHash }) !== digest) throw new Error('the digest does not fit the verdict')
    const verdict: Verdict = {
      status: status === 1 ? 'pass' : 'fail', reason, reasonId: reasonId(reason), score: score.toString(), units: units.toString(),
      outputHash, outputText: len ? text(output) : null, digest,
    }
    return { verdict, checkHash, inputHash: inHash, engineId: engine.id, output }
  } catch (e) {
    if (e instanceof EngineError) throw e
    throw new EngineError('engine_failure', 'The engine stopped without a verdict.', { cause: e })
  }
}

/**
 * The trial of a `code.match-reference` draft (DESIGN.md section 10): generator and reference run once on a sample seed,
 * with the reference standing in for the work. Gives the job's fuel limit, or the sentence that says why no work could pass.
 */
export async function tryReference(engine: Engine, input: { check: Uint8Array; params: Uint8Array; reference: Uint8Array; maxFuel: U64 | bigint; seed?: Hex32 }, opts: RunOptions = {}): Promise<{ ok: true; fuelLimit: U64 } | { ok: false; text: string }> {
  const most = BigInt(input.maxFuel), room = (most - 10_000_000n) / 6n, large = { ok: false as const, text: 'This takes more fuel than a run may use. Try fewer or shorter inputs.' }
  if (room <= 0n) return large
  const { verdict: v } = await runCheck(engine, { check: input.check, params: input.params, artifact: input.reference, seed: input.seed ?? hashOf('sample seed'), fuelLimit: room }, opts)
  if (v.reasonId === 'out_of_fuel') return large
  // Every case matched when the run got as far as comparing the fuel. The reference itself is never cheap enough to pass.
  return v.reason === 1 && /^Used \d+% of the reference's fuel/.test(v.outputText ?? '') ? { ok: true, fuelLimit: (6n * BigInt(v.units) + 10_000_000n).toString() } : { ok: false, text: v.outputText ?? 'The reference did not get through its own inputs' }
}
