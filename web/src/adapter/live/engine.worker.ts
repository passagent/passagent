/** Runs checks away from the page, so that a long one never holds it up. */
import { EngineError, loadEngine, runCheck } from 'escrow-sdk/engine'
import type { Ask, Say } from './engine'

const running = new Map<number, AbortController>(), say = (m: Say) => postMessage(m)
onmessage = async ({ data }: MessageEvent<Ask>) => {
  if ('stop' in data) { running.get(data.id)?.abort(); return }
  const { id, engine, input } = data, stop = new AbortController(); running.set(id, stop); let told = 0
  try {
    const result = await runCheck(await loadEngine(engine.url, engine.id), input, { signal: stop.signal, onProgress: (p) => { const now = performance.now(); if (now - told > 60) { told = now; say({ id, used: p.unitsUsed, limit: p.fuelLimit }) } } })
    say({ id, result })
  } catch (e) { say({ id, failed: e instanceof EngineError ? e.code : 'engine_failure', text: (e as Error)?.message ?? 'The check stopped with an error.' }) }
  running.delete(id)
}
say({ ready: true })
