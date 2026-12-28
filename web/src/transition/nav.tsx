/**
 * Moving between screens.
 *   In the app a click sends a ring out from the pointer and the next screen appears inside it. Back closes the ring again.
 *   Between the landing page and the app the doors shut and open.
 * React Router starts the browser's view transition; this file only says which kind it is and where it begins.
 */
import { useCallback, useEffect, useRef, type AnchorHTMLAttributes, type MouseEvent } from 'react'
import { useHref, useLocation, useNavigate, useNavigationType } from 'react-router'
import { passDoors } from '../opening/Doors'
import { CONFIG } from '../config'
import { glide, reducedMotion } from '../lib/env'
import './nav.css'

const html = document.documentElement
/**
 * Safari's engine crashes when a styled view transition runs on Back or Forward (seen in WebKit, December 2026).
 * There, and in browsers without view transitions, `usePageArrival` draws the same ring on the page itself.
 */
const native = 'startViewTransition' in document && !/apple/i.test(navigator.vendor)
const isApp = (p: string) => p !== '/'
let point = { x: innerWidth / 2, y: innerHeight / 2 }
addEventListener('pointerdown', (e) => { point = { x: e.clientX, y: e.clientY } }, { capture: true, passive: true })

export function markNav(kind: 'ring' | 'back' | 'plain', at = point) {
  html.dataset.nav = kind
  html.style.setProperty('--x', `${at.x}px`); html.style.setProperty('--y', `${at.y}px`)
  html.style.setProperty('--r', `${Math.ceil(Math.hypot(Math.max(at.x, innerWidth - at.x), Math.max(at.y, innerHeight - at.y)))}px`)
}
// Registered before the router's own listener, so the kind is known when the router starts the transition.
let moved = false
addEventListener('popstate', () => { moved = true; markNav('back') })

/** Parts of a page carry `data-part`, not `id`: the router jumps to an id by itself, and two hands on the scroll position stop each other. */
const partOf = (hash: string) => (hash.length > 1 ? document.querySelector<HTMLElement>(`[data-part="${CSS.escape(plain(hash.slice(1)))}"]`) : null)
/** An address can hold anything, also a % that stands for nothing. */
const plain = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
/** Moves to the part of this page that `hash` names, or to the top. */
let letGo = () => {}
/** Holds the page at a part while the parts above it are still filling in. The first touch, or a new address, lets go. */
function hold(el: HTMLElement) {
  letGo()
  // the observer also reports once at the start: only a page that really changed its height is put right, so a glide is not cut short
  let high = document.body.offsetHeight
  const grow = new ResizeObserver(() => { const now = document.body.offsetHeight; if (now !== high) { high = now; el.scrollIntoView({ behavior: 'instant' }) } })
  const hands = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'popstate']
  const stop = () => { grow.disconnect(); clearTimeout(t); hands.forEach((h) => removeEventListener(h, stop)) }, t = setTimeout(stop, 2500)
  grow.observe(document.body); hands.forEach((h) => addEventListener(h, stop, { passive: true })); letGo = stop
}
function moveTo(hash: string) {
  const el = partOf(hash); letGo()
  if (el) { hold(el); el.scrollIntoView({ behavior: glide() }) } else scrollTo({ top: 0, behavior: glide() })
}
/** Opens a page at the part its address names. Back and Forward keep their own place. */
export function useOpenAt() {
  const { hash } = useLocation(), type = useNavigationType()
  useEffect(() => {
    const el = partOf(hash); if (!el || (type === 'POP' && moved)) return
    hold(el); el.scrollIntoView({ behavior: 'instant' })
    return () => letGo()
  }, []) // eslint-disable-line
  useEffect(() => {
    // an entry without a state is not one of the router's: somebody changed the address by hand
    const on = () => { if (history.state === null) setTimeout(() => moveTo(location.hash), 60) }
    addEventListener('hashchange', on); return () => removeEventListener('hashchange', on)
  }, [])
}
/** The name of the page in the tab, in the history and for a screen reader. */
export function useTitle(name?: string) { useEffect(() => { document.title = name ? `${name} · ${CONFIG.name}` : CONFIG.name }, [name]) }

export function useGo() {
  const nav = useNavigate(), here = useLocation()
  return useCallback((to: string, opts: { at?: { x: number; y: number }; replace?: boolean; shared?: HTMLElement | null } = {}) => {
    const path = to.split(/[?#]/)[0] || here.pathname, hash = /#.+$/.exec(to)?.[0] ?? ''
    moved = true
    if (isApp(path) !== isApp(here.pathname)) { void passDoors(() => { markNav('plain'); void nav(to, { replace: opts.replace, flushSync: true }) }, !!hash); return }
    // the same page: no transition, and a link to where we are leaves no second entry behind
    if (path === here.pathname) {
      if (to !== here.pathname + here.search + here.hash) void nav(to, { replace: opts.replace, preventScrollReset: true })
      moveTo(hash); return
    }
    markNav('ring', opts.at)
    // the picture on the card and the picture on the page are the same object
    document.querySelectorAll<HTMLElement>('[data-shared]').forEach((e) => { e.style.viewTransitionName = '' })
    if (opts.shared) opts.shared.style.viewTransitionName = 'shared-figure'
    void nav(to, { replace: opts.replace, viewTransition: native && !reducedMotion(), flushSync: true })
  }, [nav, here.pathname, here.search, here.hash])
}

type GoProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { to: string; shared?: string }
/** A real link: it can be opened in a new tab, and a plain click moves with the ring or the doors. */
export function Go({ to, onClick, shared, ...rest }: GoProps) {
  const go = useGo(), href = useHref(to)
  return <a {...rest} href={href} onClick={(e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || rest.target === '_blank') return
    e.preventDefault()
    const b = e.currentTarget.getBoundingClientRect()
    go(to, { at: e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: b.left + b.width / 2, y: b.top + b.height / 2 }, shared: shared ? e.currentTarget.querySelector<HTMLElement>(shared) : null })
  }} />
}

/** Put on the element that holds the page. Does nothing where the browser's own view transition runs. */
export function usePageArrival<T extends HTMLElement>() {
  const ref = useRef<T>(null), { pathname } = useLocation(), type = useNavigationType(), first = useRef(true)
  useEffect(() => {
    const el = ref.current
    // the link that was pressed is gone with its page: the keyboard goes on in the new one
    if (moved && el && document.activeElement === document.body) { el.tabIndex = -1; el.focus({ preventScroll: true }) }
    if (first.current) { first.current = false; return }
    if (native || !el || reducedMotion() || html.dataset.nav === 'plain') return
    if (type === 'POP') { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' }); return }
    const b = el.getBoundingClientRect(), x = point.x - b.left, y = point.y - b.top
    el.animate([{ clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(${Math.hypot(innerWidth, innerHeight)}px at ${x}px ${y}px)` }], { duration: 480, easing: 'cubic-bezier(.4, 0, .15, 1)' })
  }, [pathname]) // eslint-disable-line
  return ref
}
