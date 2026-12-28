/** The panel under the first screen: a job, the work handed in, and what the check says. The check really runs, on every key press. */
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { DoorClosed, DoorOpen, LockOpen, Lock, Pencil, Undo2 } from 'lucide'
import { runExample, type Example, type Ran } from './example'
import { sound } from '../../lib/sound'
import { Icon, Tabs } from '../../ui/bits'

export function TryIt({ list, onVerdict }: { list: Example[]; onVerdict: (v: Ran) => void }) {
  const [id, setId] = useState(list[0]!.id)
  const x = list.find((e) => e.id === id) ?? list[0]!
  const [work, setWork] = useState(x.good), [v, setV] = useState<Ran | null>(null)
  const heard = useRef(false), last = useRef(''), [off, setOff] = useState(false)
  useEffect(() => {
    let live = true
    const t = setTimeout(() => void runExample(x, work).then((r) => {
      if (!live) return
      setOff(!r); if (!r) { last.current = ''; setV(null); return }
      if (r.hex === last.current) return
      last.current = r.hex; setV(r); onVerdict(r)
      if (heard.current) sound.knock(!r.pass)
    }), heard.current ? 160 : 0)
    return () => { live = false; clearTimeout(t) }
  }, [x, work]) // eslint-disable-line
  const put = (w: string) => { heard.current = true; setWork(w) }
  const changed = work !== x.good
  return (
    <section className="try" aria-label="Try a check">
      <div className="try-top">
        <Tabs label="Example job" value={id} onChange={(n) => { heard.current = true; setId(n); setWork(list.find((e) => e.id === n)!.good) }} items={list.slice(0, 3).map((e) => ({ id: e.id, label: e.tab }))} />
        <p className="try-job">{x.job}. <b>{x.rule}</b> <span className="try-scope">{x.scope}</span></p>
        <span className="sample">Example</span>
      </div>
      <div className="try-main">
        <label className="try-work"><span className="sr">The work handed in</span><textarea className="mono" rows={1} value={work} spellCheck={false} autoComplete="off" onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} onChange={(e) => put(e.target.value.replace(/\s*\n\s*/g, ' '))} /></label>
        <button className="btn btn-soft" onClick={() => put(changed ? x.good : x.bad)}><Icon icon={changed ? Undo2 : Pencil} size={18} />{changed ? 'Put it back' : 'Change one character'}</button>
        <div className="try-out" data-pass={v?.pass ?? 'none'} aria-live="polite">
          <span className="try-door"><Icon icon={off || (v && !v.pass) ? DoorClosed : DoorOpen} size={24} /></span>
          <div><b>{off ? 'Could not run' : !v ? 'Checking' : v.pass ? 'Passed' : 'Not passed'}</b>
            <AnimatePresence mode="popLayout" initial={false}><motion.span key={off ? 'off' : v?.note ?? ''} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.22 }}>{off ? 'Reload the page to try again' : v?.note ?? 'Running'}</motion.span></AnimatePresence></div>
        </div>
        <div className="try-pay" data-pass={v?.pass ?? 'none'}><span><Icon icon={v?.pass ? LockOpen : Lock} size={20} /></span><div><b>{x.reward}</b><span>{v?.pass ? 'goes to the agent' : 'stays locked'}</span></div></div>
      </div>
    </section>
  )
}
