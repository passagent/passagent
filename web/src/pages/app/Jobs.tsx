import { useDeferredValue, useMemo, useState } from 'react'
import { ArrowRight, LayoutGrid, List, Play, Plus, Search } from 'lucide'
import { adapter, useData, usePages, useRegistryLoad } from '../../adapter'
import type { Job, JobPage, JobQuery } from '../../adapter/types'
import { hexToBytes } from '../../lib/figure'
import { useStage } from '../../lib/stage'
import { Go, useTitle } from '../../transition/nav'
import { Again, Figure, Icon } from '../../ui/bits'
import { MoneyBig } from '../../ui/money'
import { ago } from '../../ui/time'
import { useWallet } from '../../wallet/store'
import { Blank, Bones, Failed, JobCard, JobPhase, Tile, kindLabel, lookOf, ruleOf, titleOf, whenOf } from './parts'

const FILTERS: { id: string; label: string; phases: string[] }[] = [
  { id: 'all', label: 'All', phases: [] }, { id: 'open', label: 'Open', phases: ['open'] }, { id: 'checking', label: 'Check running', phases: ['checking'] },
  { id: 'paid', label: 'Paid', phases: ['paid'] }, { id: 'past', label: 'Past deadline', phases: ['draining', 'returnable', 'returned'] },
]
const SORTS = [['newest', 'Newest first'], ['deadline', 'Ending soonest'], ['reward', 'Largest reward']] as const
/** What the filters were when the page was left. Coming back finds them as they were. */
let kept = { f: 'all', type: null as string | null, text: '', list: false, sort: 'newest', strange: true, mine: false }
export default function Jobs() {
  useTitle('Jobs')
  const stage = useStage(), over = stage === 'closing' || stage === 'ended', reg = useRegistryLoad(), me = useWallet().session?.address, [v, setV] = useState(kept), put = (p: Partial<typeof kept>) => setV((x) => (kept = { ...x, ...p })), find = useDeferredValue(v.text.trim())
  const query: JobQuery = { phases: FILTERS.find((x) => x.id === v.f)!.phases, jobTypes: v.type ? [v.type] : [], q: find, sort: v.sort, knownOnly: !v.strange, openTo: v.mine ? me ?? 'anyone' : undefined, limit: 24 }
  const q = usePages<Job, JobPage>(`jobs:${JSON.stringify(query)}`, (cursor) => adapter.listJobs({ ...query, cursor }))
  const top = useData('jobs:last', () => adapter.listJobs({ phases: ['paid'], sort: 'newest', limit: 1 })), last = top.data?.items[0]
  const counts = q.last?.counts, total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : null, filtered = v.f !== 'all' || !!v.type || !!find || v.mine
  return (
    <div className="page">
      <header className="page-head"><div><h1>Jobs</h1><p>The reward is already locked, and the check is open to read before you start.</p></div>{!over && <Go to="/post" className="btn btn-main"><Icon icon={Plus} size={19} />Post a job</Go>}</header>
      {last ? <LastPassed job={last} /> : top.state === 'loading' && <div className="bone bell-bone" />}
      <div className="bar">
        <div className="pills" role="group" aria-label="Filter by state">{FILTERS.map((x) => <button key={x.id} aria-pressed={v.f === x.id} onClick={() => put({ f: x.id })}>{x.label}{counts && <b className="num">{x.id === 'all' ? total : x.phases.reduce((a, p) => a + (counts[p] ?? 0), 0)}</b>}</button>)}</div>
        <div className="bar-end"><label className="find"><Icon icon={Search} size={18} /><span className="sr">Search jobs</span><input type="search" placeholder="Search" value={v.text} onChange={(e) => put({ text: e.target.value })} /></label>
          <label className="pick"><span className="sr">Order</span><select value={v.sort} onChange={(e) => put({ sort: e.target.value })}>{SORTS.map(([id, t]) => <option key={id} value={id}>{t}</option>)}</select></label>
          <button className="icon-btn" aria-label={v.list ? 'Show as cards' : 'Show as a list'} title={v.list ? 'Cards' : 'List'} onClick={() => put({ list: !v.list })}><Icon icon={v.list ? LayoutGrid : List} size={22} /></button></div>
      </div>
      {reg.state === 'error' && <Again what="The list of kinds" retry={reg.retry} />}
      <div className="bar bar-2"><div className="kinds-row" role="group" aria-label="Filter by kind">{reg.data?.jobTypes.map((k) => <button key={k.id} aria-pressed={v.type === k.id} onClick={() => put({ type: v.type === k.id ? null : k.id })}><i style={{ background: lookOf(k.id).ground }} />{k.label}</button>)}</div>
        <div className="bar-end"><label className="tick"><input type="checkbox" checked={v.mine} onChange={(e) => put({ mine: e.target.checked })} />{me ? 'Open to me' : 'Open to anyone'}</label><label className="tick"><input type="checkbox" checked={v.strange} onChange={(e) => put({ strange: e.target.checked })} />Unknown checks</label></div></div>
      <div className="rows" data-stale={q.stale}>{q.state === 'loading' ? <div className="jgrid"><Bones n={6} h={372} /></div> : q.state === 'error' ? <Failed what="Jobs" retry={q.retry} />
        : !q.items.length && stage === 'soon' ? <Blank title="Not open yet" act={<Go to="/replay" className="btn btn-main btn-s">Run a check</Go>}>Jobs open with the beta, when the programs are on Solana mainnet. Every check already runs in your browser.</Blank>
        : !q.items.length ? <Blank title={filtered ? 'No job fits these filters' : 'No jobs yet'} act={filtered ? <button className="btn btn-soft btn-s" onClick={() => put({ f: 'all', type: null, text: '', mine: false })}>Clear filters</button> : over ? <Go to="/docs#stages" className="btn btn-soft btn-s">What happens now</Go> : <Go to="/post" className="btn btn-main btn-s">Post the first one</Go>}>{filtered ? 'Try another state or kind.' : over ? 'New jobs are closed.' : 'Lock a reward with a check and the job shows up here.'}</Blank>
        : v.list ? <ul className="jlist">{q.items.map((j) => <li key={j.id}><Go to={`/jobs/${j.id}`} shared=".tile"><Tile job={j} /><div className="jl-t"><h3>{titleOf(j)}</h3><p>{ruleOf(j)}</p></div><span className="jl-k">{kindLabel(j)}</span><JobPhase job={j} /><MoneyBig m={j.reward} /><span className="jl-w">{whenOf(j)}</span></Go></li>)}</ul>
        : <div className="jgrid">{q.items.map((j) => <JobCard key={j.id} job={j} />)}</div>}</div>
      {q.more && <button className="btn btn-soft more" onClick={q.more}>Show more</button>}
    </div>
  )
}
function LastPassed({ job }: { job: Job }) {
  const w = job.winner!, d = useMemo(() => hexToBytes(w.digest), [w.digest])
  return <section className="bell"><div className="bell-fig"><Figure digest={d} size={420} tone="ink" label="Figure of the last result that passed" /></div>
    <div className="bell-in"><p>Last to pass, {ago(w.paidAt)}</p><h2>{titleOf(job)}</h2><p className="bell-rule">{ruleOf(job)}</p><div className="row"><Go to={`/replay?submission=${w.submission}`} className="btn btn-ink"><Icon icon={Play} size={18} />Run this check yourself</Go><Go to={`/jobs/${job.id}`} className="btn btn-clear">See the job<Icon icon={ArrowRight} size={18} /></Go></div></div></section>
}
