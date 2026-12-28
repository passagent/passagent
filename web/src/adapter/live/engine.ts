/**
 * The page's side of the engine worker: one worker for all runs, started with the first one.
 * Some browsers and filters refuse workers, or their script. There the check runs on the page itself, in slices short enough to keep it alive.
 */
import { EngineError, loadEngine, runCheck, type RunInput, type RunOptions, type RunResult } from 'escrow-sdk/engine'

interface Source { id: string; url: string }
export type Ask = { id: number; engine: Source; input: RunInput } | { id: number; stop: true }
export type Say = { ready: true } | { id: number } & ({ used: string; limit: string } | { result: RunResult } | { failed: string; text: string })
interface Waiting { yes: (r: RunResult) => void; no: (e: Error) => void; engine: Source; input: RunInput; opts: RunOptions; off: () => void }

/** How long a worker may take to say that it is there. */
const START = 5000
let worker: Worker | null = null, noWorker = false, last = 0
const waiting = new Map<number, Waiting>()
const settle = (id: number, f: (w: Waiting) => void) => { const w = waiting.get(id); if (!w) return; waiting.delete(id); w.off(); f(w) }
const onPage = ({ engine, input, opts, yes, no }: Pick<Waiting, 'engine' | 'input' | 'opts' | 'yes' | 'no'>) => {
  let told = 0; const onProgress: RunOptions['onProgress'] = (p) => { const now = performance.now(); if (now - told > 60) { told = now; opts.onProgress?.(p) } }
  loadEngine(engine.url, engine.id).then((e) => runCheck(e, input, { signal: opts.signal, onProgress, sliceUnits: 1_000_000 })).then(yes, no)
}

function open(): Worker {
  if (worker) return worker
  const w = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: 'engine' }); let ready = false
  // One that never started: what waits runs here. One that has died: everybody hears about it, and the next run gets a new one.
  const gone = () => {
    clearTimeout(late); w.terminate(); if (worker !== w) return
    worker = null; if (!ready) noWorker = true
    for (const id of [...waiting.keys()]) settle(id, (x) => (ready ? x.no(new EngineError('engine_failure', 'The check stopped with an error in this browser.')) : onPage(x)))
  }
  const late = setTimeout(gone, START)
  w.onmessage = ({ data }: MessageEvent<Say>) => {
    if ('ready' in data) { ready = true; clearTimeout(late) }
    else if ('used' in data) waiting.get(data.id)?.opts.onProgress?.({ unitsUsed: data.used, fuelLimit: data.limit })
    else settle(data.id, (x) => ('result' in data ? x.yes(data.result) : x.no(new EngineError(data.failed, data.text))))
  }
  w.onerror = (e) => { e.preventDefault(); gone() }
  return (worker = w)
}
export const runInWorker = (from: Source, given: RunInput, opts: RunOptions): Promise<RunResult> => new Promise((yes, no) => {
  if (opts.signal?.aborted) return no(new EngineError('aborted', 'Stopped.'))
  const id = ++last, engine = { id: from.id, url: new URL(from.url, location.href).href }, input = { ...given, fuelLimit: BigInt(given.fuelLimit) }; let w: Worker | null = null
  if (!noWorker) try { w = open() } catch { noWorker = true }
  if (!w) return onPage({ engine, input, opts, yes, no })
  const to = w, stop = () => { to.postMessage({ id, stop: true } satisfies Ask); settle(id, (x) => x.no(new EngineError('aborted', 'Stopped.'))) }
  waiting.set(id, { yes, no, engine, input, opts, off: () => opts.signal?.removeEventListener('abort', stop) })
  opts.signal?.addEventListener('abort', stop, { once: true })
  to.postMessage({ id, engine, input } satisfies Ask)
})
