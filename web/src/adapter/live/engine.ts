/** The page's side of the engine worker: one worker for all runs, started with the first one. */
import { EngineError, type RunInput, type RunOptions, type RunResult } from 'escrow-sdk/engine'

export type Ask = { id: number; engine: { id: string; url: string }; input: RunInput } | { id: number; stop: true }
export type Say = { id: number } & ({ used: string; limit: string } | { result: RunResult } | { failed: string; text: string })
interface Waiting { yes: (r: RunResult) => void; no: (e: Error) => void; opts: RunOptions; off: () => void }

let worker: Worker | null = null, last = 0
const waiting = new Map<number, Waiting>()
const settle = (id: number, f: (w: Waiting) => void) => { const w = waiting.get(id); if (!w) return; waiting.delete(id); w.off(); f(w) }
function open(): Worker {
  if (worker) return worker
  const w = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: 'engine' })
  w.onmessage = ({ data }: MessageEvent<Say>) => {
    if ('used' in data) waiting.get(data.id)?.opts.onProgress?.({ unitsUsed: data.used, fuelLimit: data.limit })
    else settle(data.id, (x) => ('result' in data ? x.yes(data.result) : x.no(new EngineError(data.failed, data.text))))
  }
  // a worker that could not start or has died: everybody hears about it, and the next run gets a new one
  w.onerror = (e) => { e.preventDefault(); if (worker === w) worker = null; w.terminate(); for (const id of [...waiting.keys()]) settle(id, (x) => x.no(new EngineError('engine_failure', 'The check stopped with an error in this browser.'))) }
  return (worker = w)
}
export const runInWorker = (engine: { id: string; url: string }, input: RunInput, opts: RunOptions): Promise<RunResult> => new Promise((yes, no) => {
  if (opts.signal?.aborted) return no(new EngineError('aborted', 'Stopped.'))
  const id = ++last, w = open(), stop = () => { w.postMessage({ id, stop: true } satisfies Ask); settle(id, (x) => x.no(new EngineError('aborted', 'Stopped.'))) }
  waiting.set(id, { yes, no, opts, off: () => opts.signal?.removeEventListener('abort', stop) })
  opts.signal?.addEventListener('abort', stop, { once: true })
  w.postMessage({ id, engine: { id: engine.id, url: new URL(engine.url, location.href).href }, input: { ...input, fuelLimit: BigInt(input.fuelLimit) } } satisfies Ask)
})
