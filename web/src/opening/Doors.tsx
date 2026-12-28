/**
 * The double door. Closed, the two leaves fill the window and together show the bell.
 * `Opening` plays once per session on the landing page. `passDoors` closes and opens them again around a page change.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Mark } from '../ui/Mark'
import { reducedMotion } from '../lib/env'
import { sound } from '../lib/sound'
import './doors.css'

const SEEN = 'door-opened'
const seen = () => { try { return sessionStorage.getItem(SEEN) === '1' } catch { return false } }
const setSeen = () => { try { sessionStorage.setItem(SEEN, '1') } catch { /* storage may be blocked */ } }
const atFront = () => import.meta.env.MODE === 'preview' || location.pathname === '/'
export const shouldOpen = () => atFront() && !seen() && !reducedMotion()

type Mode = 'off' | 'waiting' | 'opening' | 'closing'
let pass: ((change: () => void) => Promise<void>) | null = null
/** Runs `change` while the doors are shut. Falls back to a plain change when motion is reduced. `placed`: the next page puts itself at the right spot. */
export async function passDoors(change: () => void, placed = false) { const go = () => { change(); if (!placed) window.scrollTo(0, 0) }; if (pass && !reducedMotion()) await pass(go); else go() }

/** Called when the leaves start to move, so the scene behind can move at the same moment. */
const openers = new Set<() => void>()
export const onDoorsOpen = (f: () => void) => { openers.add(f); return () => { openers.delete(f) } }
let closed = false
export const doorsClosed = () => closed

/** When the two knocks land, in milliseconds. The sound uses the same gap. */
const KNOCKS = [0, 210]
const EASE_OPEN = 'cubic-bezier(.62,.02,.18,1)', EASE_SHUT = 'cubic-bezier(.5,0,.2,1)'

export function Doors() {
  const [mode, setMode] = useState<Mode>(() => (closed = shouldOpen()) ? 'waiting' : 'off')
  const root = useRef<HTMLDivElement>(null)
  const busy = useRef(false)
  const q = (s: string) => Array.from(root.current?.querySelectorAll<HTMLElement | SVGElement>(s) ?? [])

  const swing = (open: boolean, ms: number, easing: string) => Promise.all([
    ...q('.leaf-l').map((e) => e.animate([{ transform: 'rotateY(0)' }, { transform: 'rotateY(-104deg)' }], { duration: ms, easing, fill: 'both', direction: open ? 'normal' : 'reverse' }).finished),
    ...q('.leaf-r').map((e) => e.animate([{ transform: 'rotateY(0)' }, { transform: 'rotateY(104deg)' }], { duration: ms, easing, fill: 'both', direction: open ? 'normal' : 'reverse' }).finished),
    ...q('.leaf-shade').map((e) => e.animate([{ opacity: 0 }, { opacity: 0.62 }], { duration: ms, easing, fill: 'both', direction: open ? 'normal' : 'reverse' }).finished),
  ])

  const enter = async (byVisitor: boolean, fast = false) => {
    if (busy.current) return
    busy.current = true; setSeen(); setMode('opening')
    if (byVisitor) sound.knock()
    const caps = root.current?.querySelectorAll('.door-cap') ?? []
    // two knocks: each one jolts the mark and sends out a ring
    KNOCKS.forEach((delay) => caps.forEach((c) => c.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(13px)', offset: 0.3 }, { transform: 'translateY(0)' }], { duration: 190, delay, easing: 'cubic-bezier(.3,0,.2,1)' })))
    q('.door-ring').forEach((r, i) => r.animate([{ transform: 'translate(-50%,-50%) scale(.12)', opacity: 0.9 }, { transform: 'translate(-50%,-50%) scale(1)', opacity: 0 }], { duration: 1300, delay: 40 + KNOCKS[i]!, easing: 'cubic-bezier(.16,.7,.3,1)', fill: 'both' }))
    q('.door-hint').forEach((h) => h.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'both' }))
    // the leaves give a little under each knock
    if (!fast) {
      KNOCKS.forEach((delay) => q('.leaf').forEach((l, i) => l.animate([0, 1, -0.6, 0].map((k) => ({ transform: `translateX(${k * (i ? 6 : -6)}px)` })), { duration: 190, delay: 20 + delay, easing: 'ease-out' })))
      await new Promise((r) => setTimeout(r, 700))
    }
    closed = false
    openers.forEach((f) => f())
    q('.door-light').forEach((l) => l.animate([{ opacity: 1 }, { opacity: 0.9, offset: 0.25 }, { opacity: 0 }], { duration: fast ? 700 : 1250, easing: 'ease-in-out', fill: 'both' }))
    await swing(true, fast ? 720 : 1250, EASE_OPEN)
    busy.current = false; setMode('off')
  }

  // the door is knocked on by itself if nobody does it
  useEffect(() => {
    if (mode !== 'waiting') return
    document.documentElement.classList.remove('door')
    const t = setTimeout(() => void enter(false), 1500)
    const key = (e: KeyboardEvent) => { if (e.key !== 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) void enter(true, true) }
    window.addEventListener('keydown', key)
    return () => { clearTimeout(t); window.removeEventListener('keydown', key) }
  }, [mode]) // eslint-disable-line

  const change = useRef<{ fn: () => void; done: () => void } | null>(null)
  useEffect(() => {
    pass = (fn) => {
      if (busy.current) { fn(); return Promise.resolve() }
      busy.current = true
      return new Promise((done) => { change.current = { fn, done }; setMode('closing') })
    }
    return () => { pass = null }
  }, [])
  useLayoutEffect(() => {
    if (mode !== 'closing' || !change.current) return
    const { fn, done } = change.current; change.current = null
    void (async () => {
      q('.door-light').forEach((l) => l.animate([{ opacity: 0 }, { opacity: 0.85 }], { duration: 430, fill: 'both' }))
      await swing(false, 430, EASE_SHUT)
      root.current?.querySelectorAll('.door-cap').forEach((c) => c.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(11px)', offset: 0.4 }, { transform: 'translateY(0)' }], { duration: 220 }))
      fn()
      await new Promise((r) => setTimeout(r, 170))
      q('.door-light').forEach((l) => l.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 480, fill: 'both' }))
      await swing(true, 560, EASE_OPEN)
      busy.current = false; setMode('off'); done()
    })()
  }, [mode]) // eslint-disable-line

  if (mode === 'off') return null
  const waiting = mode === 'waiting'
  return (
    <div className="doors" ref={root} data-mode={mode} onClick={waiting ? () => void enter(true) : undefined}>
      <div className="door-light" />
      {(['l', 'r'] as const).map((s) => (
        <div key={s} className={`leaf leaf-${s}`}>
          <div className="leaf-face"><div className="leaf-panel" /><DoorBell /><div className="leaf-shade" /></div>
          <div className="leaf-edge" />
        </div>
      ))}
      {KNOCKS.map((i) => <svg key={i} className="door-ring" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="49" /></svg>)}
      {waiting && <button className="door-hint" autoFocus>Knock knock</button>}
    </div>
  )
}

function DoorBell() {
  const ref = useRef<SVGGElement>(null)
  useLayoutEffect(() => { ref.current?.classList.add('door-cap') }, [])
  return <Mark className="door-bell" capRef={ref} />
}
