import { useEffect, useId, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { MorphIcon } from 'morphicons/react'
import { RotateCcw, Volume2, VolumeX } from 'lucide'
import { settle, type Digest } from '../lib/figure'
import { sound } from '../lib/sound'

type IconData = Parameters<typeof MorphIcon>[0]['icon']
/** Every icon of the site. Change `icon` and it morphs into the next one. */
export const Icon = ({ icon, size = 20, w = 1.9 }: { icon: IconData; size?: number; w?: number }) => <MorphIcon icon={icon} size={size} strokeWidth={w} reducedMotion="user" />

export function Tabs<T extends string>({ items, value, onChange, label }: { items: readonly { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; label: string }) {
  const id = useId(), row = useRef<HTMLDivElement>(null)
  // where the row is wider than the window, the chosen tab is brought into it
  useEffect(() => { const l = row.current, b = l?.querySelector<HTMLElement>('[aria-selected="true"]'); if (l && b) l.scrollLeft = b.offsetLeft - (l.clientWidth - b.offsetWidth) / 2 }, [value, items.length])
  return (
    <div className="tabs" role="tablist" ref={row} aria-label={label} onKeyDown={(e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      if (!d) return
      const i = (items.findIndex((x) => x.id === value) + d + items.length) % items.length
      onChange(items[i]!.id); (e.currentTarget.children[i] as HTMLElement).focus()
    }}>
      {items.map((x) => (
        <button key={x.id} role="tab" aria-selected={x.id === value} tabIndex={x.id === value ? 0 : -1} onClick={() => onChange(x.id)}>
          {x.id === value && <motion.i layoutId={id} transition={{ type: 'spring', stiffness: 520, damping: 42 }} />}<span>{x.label}</span>
        </button>
      ))}
    </div>
  )
}

/** One line for a part of a page that did not load, with a way to ask again. */
export const Again = ({ what, retry }: { what: string; retry: () => void }) => <p className="again" role="alert">{what} did not load.<button onClick={retry}><Icon icon={RotateCcw} size={16} />Try again</button></p>

/** Text that sharpens as it arrives. */
export function Rise({ children, i = 0, className, as = 'div' }: { children: ReactNode; i?: number; className?: string; as?: 'div' | 'li' | 'p' }) {
  const M = motion[as]
  return <M className={className} initial={{ opacity: 0, y: 18, filter: 'blur(10px)' }} whileInView={{ opacity: 1, y: 0, filter: 'blur(0px)' }} viewport={{ once: true, amount: 0.4 }} transition={{ duration: 0.6, delay: i * 0.08, ease: [0.22, 1, 0.36, 1] }}>{children}</M>
}

const cache = new Map<string, { xy: Float32Array; heap: Float32Array }>()
/**
 * A small still picture of a digest. With no digest it shows an empty plate. Same function as the plate on the landing page.
 * `plate` draws the metal plate too, `sand` and `ink` only the grains, for coloured cards.
 */
export function Figure({ digest, size = 96, tone = 'plate', label }: { digest: Digest | null; size?: number; tone?: 'plate' | 'sand' | 'ink'; label?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const key = useMemo(() => (digest ? Array.from(digest).join(',') : ''), [digest])
  useEffect(() => {
    const c = ref.current; if (!c) return
    const dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(size * dpr), n = Math.round(Math.min(26000, 1500 + size * size * 0.13)), h = W / 2
    c.width = c.height = W
    const g = c.getContext('2d')!, R = W * (tone === 'plate' ? 0.485 : 0.47)
    if (tone === 'plate') {
      const disc = (r: number, y: number, fill: string | CanvasGradient) => { g.fillStyle = fill; g.beginPath(); g.arc(h, h + y, r, 0, 7); g.fill() }
      const rim = g.createLinearGradient(0, 0, W, W); rim.addColorStop(0, '#8d8177'); rim.addColorStop(0.35, '#2d2926'); rim.addColorStop(0.7, '#4c443f'); rim.addColorStop(1, '#1c1917')
      disc(R, 0, rim)
      const face = g.createConicGradient(-0.9, h, h); for (const [t, k] of [[0, '#3b3632'], [0.12, '#1c1a18'], [0.36, '#161413'], [0.5, '#332f2b'], [0.62, '#1a1816'], [0.86, '#151312'], [1, '#3b3632']] as const) face.addColorStop(t, k)
      disc(R * 0.982, 0, face)
    }
    if (!digest) return
    const id = `${key}:${n}`
    let p = cache.get(id)
    if (!p) { const heap = new Float32Array(n); p = { xy: settle(digest, n, 3, 0.03, heap), heap }; if (cache.size > 160) cache.clear(); cache.set(id, p) }
    const r = R * (tone === 'plate' ? 0.95 : 1), dot = Math.max(dpr * 0.9, W / 230), at = (i: number) => [h + p.xy[i * 2]! * r, h - p.xy[i * 2 + 1]! * r] as const
    if (tone === 'plate') { g.fillStyle = 'rgba(0,0,0,.32)'; for (let i = 0; i < n; i++) { const [x, y] = at(i); g.fillRect(x + dot * 0.9, y + dot * 1.2, dot * 1.3, dot * 1.3) } }
    const shades = tone === 'ink' ? ['#1d0912'] : tone === 'sand' ? ['#f4efe6'] : ['#6f553a', '#a98660', '#cfae82', '#e9d0a8', '#fbeccd']
    for (let i = 0; i < n; i++) {
      const [x, y] = at(i), v = ((i * 7919) % 101) / 101
      if (tone === 'plate') g.fillStyle = shades[Math.max(0, Math.min(4, Math.round(2 + p.heap[i]! * 1.7 + (v - 0.5) * 1.8)))]!
      else { g.fillStyle = shades[0]!; g.globalAlpha = 0.4 + v * 0.6 }
      g.fillRect(x, y, dot, dot)
    }
  }, [key, size, tone]) // eslint-disable-line
  return <canvas ref={ref} className="fig" data-tone={tone} style={{ width: size, height: size }} role={label === '' ? 'presentation' : 'img'} aria-label={label === '' ? undefined : label ?? (digest ? 'Figure drawn from the digest' : 'Empty plate, no result yet')} />
}

export function SoundButton() {
  const on = useSyncExternalStore(sound.subscribe, () => sound.on)
  return <button className="icon-btn" onClick={() => sound.toggle()} aria-pressed={on} aria-label={on ? 'Turn the sound off' : 'Turn the sound on'} title={on ? 'Sound on' : 'Sound off'}><Icon icon={on ? Volume2 : VolumeX} /></button>
}
