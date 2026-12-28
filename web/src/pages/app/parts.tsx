import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowUpRight, CloudOff, FileText, RotateCcw } from 'lucide'
import type { Address, Job, JobTypeInfo, Ref, Submission } from '../../adapter/types'
import { explorer } from '../../lib/explorer'
import { hexToBytes, sha256, type Digest } from '../../lib/figure'
import { Go } from '../../transition/nav'
import { Figure, Icon } from '../../ui/bits'
import { CopyLine } from '../../ui/Copy'
import { lookOf } from '../../ui/look'
import { MoneyBig } from '../../ui/money'
import { ago, left } from '../../ui/time'
import { short, useWallet } from '../../wallet/store'

export { CopyLine, lookOf }
export const PHASE: Record<string, string> = { open: 'Open', checking: 'Check running', draining: 'Closing', returnable: 'Not passed', paid: 'Paid', returned: 'Returned' }
export const SUB: Record<string, string> = { committed: 'Hash handed in', revealed: 'Being checked', passed: 'Passed', failed: 'Not passed', abandoned: 'Never shown', unjudged: 'No answer in time', void: 'Paid to another' }
export const EVENT: Record<string, string> = {
  'job.created': 'Reward locked with the check', 'submission.committed': 'Hash of the work handed in', 'submission.revealed': 'Work shown', 'submission.abandoned': 'Work never shown, turn skipped', 'verdict.proposed': 'A runner ran the check', 'verdict.challenged': 'Another runner got a different answer', 'verdict.voted': 'A runner voted',
  'verdict.resolved': 'Result settled', 'submission.passed': 'Check passed', 'submission.failed': 'Check not passed', 'submission.unjudged': 'No answer in time', 'job.paid': 'Reward released', 'job.returned': 'Reward returned to the poster', 'job.closed': 'Job account closed', 'submission.closed': 'Submission account closed',
}
const typeLabel = (t: Ref<JobTypeInfo> | null) => (t ? (t.known ? t.info.label : t.id) : null)
export const kindLabel = (j: Job) => typeLabel(j.jobType) ?? (j.verifier.known ? 'Own check' : 'Unknown check')
export const titleOf = (j: Job) => j.meta.title ?? 'Description not available'
export const ruleOf = (j: Job) => j.check.ruleText ?? (j.verifier.known ? 'Read the check before you start' : 'A check this site does not know')
export const whenOf = (j: Job) => (j.winner ? ago(j.winner.paidAt) : j.returnedAt ? ago(j.returnedAt) : left(j.deadline))
export const Phase = ({ s }: { s: string }) => <span className="state" data-s={s}><i />{PHASE[s] ?? s}</span>
/** The phase of a job. An open job that names its agent says so. */
export function JobPhase({ job }: { job: Job }) {
  const me = useWallet().session?.address, named = job.phase === 'open' && job.onlyWorker
  return named ? <span className="state" data-s="open" data-named={named !== me}><i />{named === me ? 'Open to you' : 'For one agent'}</span> : <Phase s={job.phase} />
}
export const SubState = ({ s }: { s: Submission }) => <span className="state" data-s={s.state === 'passed' ? 'paid' : s.state === 'revealed' ? 'checking' : s.state === 'committed' ? 'taken' : 'returned'}><i />{SUB[s.state] ?? s.state}</span>

/** The picture of a job: what the agent is given, or, once work has passed, the figure of its result. */
export function Tile({ job, big }: { job: Job; big?: boolean }) {
  const k = lookOf(job.jobType?.id), hex = job.winner?.digest, d = useMemo(() => (hex ? hexToBytes(hex) : null), [hex]), text = job.meta.inputs.find((i) => i.preview)?.preview ?? job.check.state?.target.match(/.{1,20}/g)?.join('\n') ?? ''
  return <div className="tile" data-shared data-big={big} data-ink={d ? 'dark' : k.ink} data-empty={!d && !text} style={{ background: d ? 'var(--pink)' : k.ground }}>
    {d ? <Figure digest={d} size={big ? 340 : 168} tone="ink" label="Figure of the result that passed" /> : text ? <pre>{text}</pre> : <pre>{short(job.check.checkHash, 12)}</pre>}
  </div>
}
export function JobCard({ job }: { job: Job }) {
  return <Go to={`/jobs/${job.id}`} shared=".tile" className="jcard">
    <Tile job={job} />
    <div className="jcard-in"><div className="jcard-top"><JobPhase job={job} /><span>{kindLabel(job)}</span></div><h3>{titleOf(job)}</h3><p>{ruleOf(job)}</p>
      <div className="jcard-end"><MoneyBig m={job.reward} /><span>{whenOf(job)}</span></div></div>
  </Go>
}
/** An address as a figure. The same address always looks the same. */
export function Face({ address, size = 64 }: { address: Address; size?: number }) { const [d, setD] = useState<Digest | null>(null); useEffect(() => { let live = true; void sha256(address).then((x) => { if (live) setD(x) }); return () => { live = false } }, [address]); return <Figure digest={d} size={size} label="" /> }
export const Tx = ({ sig, children = 'Transaction' }: { sig: string | null; children?: string }) => (sig ? <a className="tx" href={explorer('tx', sig)} target="_blank" rel="noreferrer">{children}<Icon icon={ArrowUpRight} size={15} /></a> : null)
export function Blank({ title, children, act }: { title: string; children: ReactNode; act?: ReactNode }) { return <div className="empty"><Icon icon={FileText} size={30} w={1.6} /><h2>{title}</h2><p>{children}</p>{act}</div> }
export function Failed({ what, retry }: { what: string; retry: () => void }) { return <div className="empty" role="alert"><Icon icon={CloudOff} size={30} w={1.6} /><h2>{what} did not load</h2><p>The service did not answer. Your wallet and your jobs are not affected.</p><button className="btn btn-soft btn-s" onClick={retry}><Icon icon={RotateCcw} size={17} />Try again</button></div> }
export const Bones = ({ n, h }: { n: number; h: number }) => <>{Array.from({ length: n }, (_, i) => <div key={i} className="bone" style={{ height: h }} />)}</>
/** Counts down once a second while a window is open. */
export function useTick(on: boolean) { const [, set] = useState(0); useEffect(() => { if (!on) return; const t = setInterval(() => set((x) => x + 1), 1000); return () => clearInterval(t) }, [on]) }
