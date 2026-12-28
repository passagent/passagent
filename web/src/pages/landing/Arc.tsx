/** Job types on an arc. It turns with the page and can be dragged. The list is the registry's: a new job type is one more card. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide'
import { Go } from '../../transition/nav'
import { Figure, Icon } from '../../ui/bits'
import { sha256, type Digest } from '../../lib/figure'
import { useRegistry } from '../../adapter'
import { reducedMotion } from '../../lib/env'
import { lookOf } from '../../ui/look'

export function Arc() {
  const kinds = useRegistry().jobTypes, box = useRef<HTMLDivElement>(null), turn = useRef(0), goal = useRef(0), shift = useRef(0), drag = useRef<{ x: number; g: number; at: number; t: number; v: number } | null>(null)
  const [figs, setFigs] = useState<(Digest | null)[]>([])
  useEffect(() => { void Promise.all(kinds.map((k) => sha256(`kind:${k.id}`))).then(setFigs) }, [kinds])
  const mid = (kinds.length - 1) / 2
  /** Turns the arc by hand, from the first card in the middle to the last one. */
  const aim = (to: number) => { goal.current = Math.max(-mid - shift.current, Math.min(mid - shift.current, to)) }
  useEffect(() => {
    const el = box.current; if (!el) return
    const cards = Array.from(el.children) as HTMLElement[]
    let raf = 0, prev = Infinity
    const still = reducedMotion()
    const paint = () => {
      const b = el.getBoundingClientRect()
      if (b.bottom > -200 && b.top < innerHeight + 200) {
        const p = 1 - (b.top + b.height / 2) / innerHeight // about 0 entering, 1 leaving
        shift.current = still ? 0 : (0.5 - p) * 1.7
        const end = Math.max(mid, 0.85), want = Math.max(-end, Math.min(end, shift.current + goal.current))
        turn.current += (want - turn.current) * (still ? 1 : 0.12)
        if (Math.abs(turn.current - prev) > 0.0004) {
          prev = turn.current
          const narrow = innerWidth < 720, step = narrow ? 15 : 12.5, R = narrow ? 1050 : 1500
          cards.forEach((c, i) => {
            const a = ((i - mid + turn.current) * step * Math.PI) / 180
            c.style.transform = `translate(-50%, 0) translate(${Math.sin(a) * R}px, ${(1 - Math.cos(a)) * R}px) rotate(${(a * 180) / Math.PI}deg)`
          })
        }
      }
      raf = requestAnimationFrame(paint)
    }
    raf = requestAnimationFrame(paint)
    return () => cancelAnimationFrame(raf)
  }, [mid])
  const list = useMemo(() => kinds.map((k, i) => {
    const look = lookOf(k.id), ink = look.ink === 'dark', own = k.id === 'custom'
    const inner = <><span className="arc-fig"><Figure digest={figs[i] ?? null} size={232} tone={ink ? 'ink' : 'sand'} label="" /></span><h3>{k.label}{own && <Icon icon={ArrowUpRight} size={24} />}</h3><p>{k.summary}</p></>
    const style = { background: look.ground, color: ink ? '#1d0912' : '#f4efe6' }
    return own ? <Go key={k.id} to="/docs#checks" className="arc-card" style={style} draggable={false}>{inner}</Go> : <article key={k.id} className="arc-card" style={style}>{inner}</article>
  }), [figs, kinds])
  return <div className="arc" ref={box}
    onFocus={(e) => { const i = Array.from(e.currentTarget.children).indexOf(e.target); if (i >= 0 && e.target.matches(':focus-visible')) aim(mid - i - shift.current) }}
    onPointerDown={(e) => { drag.current = { x: e.clientX, g: goal.current, at: e.clientX, t: e.timeStamp, v: 0 } }}
    onPointerMove={(e) => { const d = drag.current; if (!d || !(e.buttons & 1)) return; if (Math.abs(e.clientX - d.x) > 6 && !e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId); aim(d.g + (e.clientX - d.x) / 300); const ms = e.timeStamp - d.t; if (ms > 0) { d.v = (e.clientX - d.at) / ms; d.at = e.clientX; d.t = e.timeStamp } }}
    onPointerUp={(e) => { const d = drag.current; drag.current = null; if (d && !reducedMotion() && e.timeStamp - d.t < 80 && Math.abs(d.v) > 0.3) aim(goal.current + Math.max(-2, Math.min(2, d.v * 0.9))) }} onPointerCancel={() => { drag.current = null }}>{list}</div>
}
