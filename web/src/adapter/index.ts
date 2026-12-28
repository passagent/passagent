/** The one place that decides where data comes from. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WalletSession } from '../wallet/store'
import type { Adapter, EventFilter, Page, Registry } from './types'
import { liveAdapter } from './live'
import { toast } from '../ui/toast'

export const adapter: Adapter<WalletSession> = liveAdapter

export type Loaded<T> = ({ state: 'loading'; data: null } | { state: 'ready'; data: T } | { state: 'error'; data: null }) & { retry: () => void }
/** The last answer per question. Going back shows it at once, so the page keeps its height and its scroll position. */
const seen = new Map<string, unknown>()
/** Every read has a number, because a slow old answer can come in after a newer one. This is the number behind each answer in `seen`. */
const from = new Map<string, number>()
let reads = 0
const remember = (key: string, v: unknown, n = ++reads) => { seen.delete(key); seen.set(key, v); from.set(key, n); if (seen.size > 80) { const old = seen.keys().next().value!; seen.delete(old); from.delete(old) } }
const outdated = (key: string, n: number) => n < (from.get(key) ?? 0)
/** After a read that failed the question is asked again, each time a little later. */
function patience() {
  let wait = 4000, t: ReturnType<typeof setTimeout> | undefined
  return { again: (get: () => void) => { clearTimeout(t); t = setTimeout(get, wait); wait = Math.min(wait * 2, 60000) }, rest: () => { clearTimeout(t); wait = 4000 } }
}
/** Said when a page keeps an answer that could not be brought up to date. Many parts can fail at once, so it is said once. */
let said = -Infinity
const behind = () => { if (performance.now() - said > 30000) { said = performance.now(); toast('This page could not be brought up to date. It tries again by itself.', true) } }
/** Everybody on the page who asked the same question. One answer, also after a retry, reaches them all. */
const asking = new Map<string, Set<(v: unknown) => void>>()

/**
 * Reads something, and reads it again when an event matches `filter`. `key` names the question. `retry` is for the error state.
 * The error state is only for a question that has no answer yet. Once there is one it stays on the page, also when a later read fails, so nothing somebody typed is lost.
 */
export function useData<T>(key: string, read: () => Promise<T>, filter: EventFilter = {}): Loaded<T> {
  type V = { state: 'loading'; data: null } | { state: 'ready'; data: T } | { state: 'error'; data: null }
  const first = (): V => (seen.has(key) ? { state: 'ready', data: seen.get(key) as T } : { state: 'loading', data: null })
  const [v, setV] = useState<V>(first), [n, setN] = useState(0), of = useRef(key)
  // the question changed: never show the old answer under it
  const now = of.current === key ? v : first()
  useEffect(() => {
    let live = true, have = seen.has(key)
    of.current = key; setV(first())
    const next = patience(), take = (data: unknown) => { have = true; setV({ state: 'ready', data: data as T }) }, all = asking.get(key) ?? new Set()
    asking.set(key, all.add(take))
    const get = async () => {
      const mine = ++reads
      try { const data = await read(); if (outdated(key, mine)) return; next.rest(); remember(key, data, mine); all.forEach((f) => f(data)) } catch {
        if (!live || outdated(key, mine)) return
        if (have) behind(); else setV({ state: 'error', data: null })
        next.again(() => void get())
      }
    }
    void get(); const off = adapter.subscribe(filter, () => void get())
    return () => { live = false; next.rest(); off(); all.delete(take); if (!all.size) asking.delete(key) }
  }, [key, n]) // eslint-disable-line
  return { ...now, retry: useCallback(() => { seen.delete(key); setN((x) => x + 1) }, [key]) }
}

export interface Pages<T, P extends Page<T>> { state: 'loading' | 'ready' | 'error'; items: T[]; last: P | null; /** a new question is being answered, the old answer is still shown */ stale: boolean; more: (() => void) | null; retry: () => void }
/** A list that arrives in pages. While a new question is on its way the old rows stay, so filters do not flicker. */
export function usePages<T, P extends Page<T> = Page<T>>(key: string, read: (cursor?: string) => Promise<P>, filter: EventFilter = {}): Pages<T, P> {
  const at = `pages:${key}`
  const [v, setV] = useState<{ key: string; pages: P[]; state: 'loading' | 'ready' | 'error' }>(() => ({ key, pages: (seen.get(at) as P[] | undefined) ?? [], state: seen.has(at) ? 'ready' : 'loading' })), [n, setN] = useState(0)
  const count = useRef(Math.max(1, v.pages.length)), call = useRef(0), have = useRef(false), [next] = useState(patience)
  const load = useCallback(async () => {
    const mine = ++call.current
    try {
      const pages: P[] = []
      for (let i = 0, c: string | undefined; i < count.current; i++) { const p = await read(c); pages.push(p); if (!p.next) break; c = p.next }
      if (mine !== call.current) return
      next.rest(); have.current = true; remember(at, pages); setV({ key, pages, state: 'ready' })
    } catch {
      if (mine !== call.current) return
      if (have.current) behind(); else setV({ key, pages: [], state: 'error' })
      next.again(() => void load())
    }
  }, [key]) // eslint-disable-line
  useEffect(() => {
    const old = seen.get(at) as P[] | undefined
    count.current = Math.max(1, old?.length ?? 1); have.current = !!old
    if (old) setV({ key, pages: old, state: 'ready' })
    void load(); const off = adapter.subscribe(filter, () => void load())
    return () => { call.current++; next.rest(); off() }
  }, [load, n]) // eslint-disable-line
  const last = v.pages.at(-1) ?? null
  return { state: v.state, items: v.pages.flatMap((p) => p.items), last, stale: v.key !== key, more: last?.next ? () => { count.current = v.pages.length + 1; void load() } : null, retry: () => { setV({ key, pages: [], state: 'loading' }); setN((x) => x + 1) } }
}

const NONE: Registry = { version: 0, updatedAt: 0, verifiers: [], pools: [], mints: [], templates: [], jobTypes: [] }
/** The `Load` versions carry the waiting and failed states, for screens that are nothing without the answer. */
export const useRegistryLoad = () => useData('registry', () => adapter.getRegistry(), { types: ['pool.created'] })
export const useRegistry = (): Registry => useRegistryLoad().data ?? NONE
export const useProtocolLoad = () => useData('protocol', () => adapter.getProtocol(), { types: ['launch'] })
export const useProtocol = () => useProtocolLoad().data

/** `adapter.runCheck` that never throws. A crash in the engine is an answer the screens know how to show. */
export const runCheck: Adapter<WalletSession>['runCheck'] = async (input, opts) => {
  try { return await adapter.runCheck(input, opts) } catch { return { ok: false, error: { code: 'engine_failure', which: null, text: 'The check stopped with an error on this page.' } } }
}
