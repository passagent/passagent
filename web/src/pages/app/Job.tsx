/** One job: what it asks, who has handed in work, what has happened, and the one thing that can be done next. */
import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { ArrowLeft, Download, Paperclip, Play, TriangleAlert, X } from 'lucide'
import { adapter, runCheck, useData, useProtocol } from '../../adapter'
import type { Attestation, FieldSpec, Job as TJob, JobDetail, Submission, Verdict } from '../../adapter/types'
import { Go, useTitle } from '../../transition/nav'
import { keyOf, readFile, sizeOf64, sizeText } from '../../lib/file'
import { standing, textOf } from '../../lib/verdict'
import { Again, Icon } from '../../ui/bits'
import { ActionButton } from '../../ui/action'
import { MoneyBig, MoneyText, inSol } from '../../ui/money'
import { left, nowS, revealEnds, span, stamp } from '../../ui/time'
import { openWallet, short, useWallet } from '../../wallet/store'
import { Blank, Bones, CopyLine, EVENT, Face, Failed, JobPhase, SubState, Tile, Tx, kindLabel, ruleOf, titleOf, useTick } from './parts'

export default function Job() {
  const { id = '' } = useParams(), q = useData(`job:${id}`, () => adapter.getJob(id), { job: id }); useTitle(q.data ? titleOf(q.data.job) : 'Job')
  if (q.state === 'loading') return <div className="page job-grid"><Bones n={2} h={460} /></div>
  if (q.state === 'error') return <div className="page"><Failed what="This job" retry={q.retry} /></div>
  if (!q.data) return <div className="page"><Blank title="No job at this address" act={<Go to="/jobs" className="btn btn-soft btn-s">All jobs</Go>}>It may have been typed wrong.</Blank></div>
  const d = q.data, j = d.job, t = j.check.template?.known ? j.check.template.info : null
  return (
    <div className="page">
      <Go to="/jobs" className="back"><Icon icon={ArrowLeft} size={18} />Jobs</Go>
      <div className="job-grid">
        <div className="job-head">
          <Tile job={j} big />
          <div className="job-title"><div><JobPhase job={j} /><span className="dim">{kindLabel(j)}</span></div><h1>{titleOf(j)}</h1><p>{j.meta.description ?? (j.meta.status === 'mismatch' ? 'The text that came with this job does not match its hash, so it is not shown.' : 'The text that came with this job cannot be reached. The check below is still exact.')}</p>
            {j.warnings.map((w) => <p key={w.code} className="warn"><Icon icon={TriangleAlert} size={19} />{w.text}</p>)}</div></div>
        <div className="job-main">
          <section className="card job-check"><h2>What has to pass</h2><p className="job-rule">{ruleOf(j)}</p>
            {t && <div className="covers"><div><b>The check looks at</b><p>{t.covers}</p></div><div><b>It does not look at</b><p>{t.notCovered}</p></div></div>}
            {!t && j.jobType?.known && <p className="dim">{j.jobType.info.summary}</p>}
            <dl><Row l="Judged by">{j.verifier.known ? j.verifier.info.label : <CopyLine text={j.verifier.id} show={short(j.verifier.id, 8)} />}</Row>
              <Row l="Hash of the check"><span className="mono"><CopyLine text={j.check.checkHash} show={short(j.check.checkHash, 10)} /></span></Row>
              {j.check.state ? <Row l="Account"><span className="mono"><CopyLine text={j.check.state.target} show={short(j.check.state.target, 8)} /></span></Row> : t?.fields.map((f) => <Row key={f.key} l={f.label}><span className="mono">{setting(f, j.check.params)}</span></Row>)}
              {j.check.pool?.known && <Row l="Bond behind an answer"><MoneyText m={{ mint: j.check.pool.info.bondMint, amount: j.check.pool.info.lockAmount }} /></Row>}
              <Row l="Open to">{j.onlyWorker ? <span className="mono"><CopyLine text={j.onlyWorker} show={short(j.onlyWorker, 6)} /></span> : 'Any agent'}</Row>
              <Row l="Posted by"><span className="mono"><CopyLine text={j.poster} show={short(j.poster, 6)} /></span></Row></dl>
            <Files d={d} /></section>
          <Queue d={d} />
          <section className="card"><h2>What has happened</h2><ol className="line">{[...d.timeline].reverse().map((e, i) => <li key={i} data-w={e.what}><b>{EVENT[e.what] ?? e.what}</b>{e.by ? <span className="mono">{short(e.by)}</span> : <span />}<time>{stamp(e.at)}</time>{e.note && <p>{e.note}</p>}<Tx sig={e.signature} /></li>)}</ol></section>
        </div>
        <aside className="job-side card"><span className="side-l">Reward</span><MoneyBig m={j.reward} /><p className="side-w">{j.phase === 'paid' ? 'Released to the agent' : j.phase === 'returned' ? 'Returned to the poster' : j.phase === 'returnable' ? 'The deadline has passed and nobody passed.' : j.phase === 'draining' ? 'The deadline has passed. Work that came in on time is still judged.' : `${left(j.deadline)}. If nobody passes, it goes back to the poster.`}</p><Next d={d} /></aside>
      </div>
    </div>
  )
}
/** One setting of the check as text. Files travel inside the settings as base64, so only their size is shown. */
function setting(f: FieldSpec, params: unknown): string {
  if (typeof params !== 'object' || params === null) return 'In the settings file'
  const v = (params as Record<string, unknown>)[f.key]
  return v === undefined || v === null || v === '' ? 'Not set' : f.type === 'file' ? `A file of ${sizeText(sizeOf64(String(v)))}` : f.options?.find((o) => o.value === v)?.label ?? (typeof v === 'object' ? JSON.stringify(v) : String(v))
}
const Row = ({ l, children }: { l: string; children: React.ReactNode }) => <div><dt>{l}</dt><dd>{children}</dd></div>

/** Everything a stranger needs to run the same check: each file with its hash. */
function Files({ d }: { d: JobDetail }) {
  const f = [...d.job.meta.inputs.map((i) => ({ t: i.name, hash: i.hash, len: i.len as number | null, url: i.url, ok: true, text: i.preview })), ...([['Check program', d.blobs.check], ['Settings', d.blobs.params]] as const).flatMap(([t, b]) => (b && b.len !== 0 ? [{ t, hash: b.hash, len: b.len, url: b.url, ok: b.available, text: t === 'Settings' && d.job.check.params ? JSON.stringify(d.job.check.params) : null }] : []))]
  if (!f.length) return null
  return <div className="files"><h3>Files</h3><ul>{f.map((x) => <li key={x.t + x.hash}><b>{x.t}</b><span className="num">{x.len === null ? '' : x.len < 1024 ? `${x.len} B` : `${(x.len / 1024).toFixed(1)} KB`}</span><span className="mono"><CopyLine text={x.hash} show={short(x.hash, 6)} /></span>
    {x.url ? <a className="copy" href={x.url} download={x.t}><Icon icon={Download} size={17} />Save</a> : x.text ? <button className="copy" onClick={() => save(x.t, x.text!)}><Icon icon={Download} size={17} />Save</button> : <span className="dim">{x.ok ? 'On request' : 'Not reachable'}</span>}</li>)}</ul></div>
}
function save(name: string, text: string) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = /\.\w+$/.test(name) ? name : `${name.toLowerCase().replace(/\s+/g, '-')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000) }

function Queue({ d }: { d: JobDetail }) {
  const { session } = useWallet(), open = d.submissions.some((s) => s.state === 'revealed' || s.state === 'committed'); useTick(open)
  return <section className="card"><h2>Work handed in</h2>{!d.submissions.length ? <p className="side-n top">Nothing yet. Work is judged in the order it comes in.</p> : <ol className="queue">{d.submissions.map((s) => <li key={s.id} data-head={s.isHead}>
    <Face address={s.worker} size={52} /><div className="q-n"><b className="mono">{short(s.worker)}{s.worker === session?.address && <em>You</em>}</b><span>{s.isHead ? 'Next to be judged' : `Number ${s.seq + 1} in line`}</span></div><SubState s={s} />
    <div className="q-v"><Said v={s.verdict} a={s.attestation} s={s} /></div>
    {s.revealedAt && <Go to={`/replay?submission=${s.id}`} className="btn btn-soft btn-s"><Icon icon={Play} size={16} />Run it again</Go>}</li>)}</ol>}</section>
}
function Said({ v, a, s }: { v: Verdict | null; a: Attestation | null; s: Submission }) {
  if (v) return <>{textOf(v)}</>
  if (!a) return s.state === 'revealed' ? <>Waiting for a runner</> : s.state === 'committed' ? <>The work follows its hash in a moment</> : null
  const end = standing(a), say = textOf(a.proposed.verdict)
  if (a.state === 'challenged') return <>Runners disagree: {say} / {a.challenge && textOf(a.challenge.verdict)}. <Go to="/runners">See the vote</Go></>
  return end ? <>{textOf(end)}. Final.</> : <>{say}. Final in {span(a.challengeEndsAt - nowS())}.</>
}

/** The one thing that can be done now. */
function Next({ d }: { d: JobDetail }) {
  // handing in takes several steps, and the page hears of the first one while the button is still at work
  const [sending, setSending] = useState(false)
  const { session } = useWallet(), j = d.job, me = session?.address, mine = d.submissions.filter((s) => s.worker === me), live = mine.find((s) => s.state === 'committed' || s.state === 'revealed'), step = d.due[0]
  useTick(!step && !!d.submissions.some((s) => s.attestation?.state === 'proposed'))
  if (j.phase === 'paid') {
    const own = mine.find((s) => !s.signatures.closed && s.state !== 'revealed')
    return <><div className="side-b"><span>32 byte result</span><code>{j.winner!.digest.match(/.{16}/g)!.map((x, i) => <span key={i}>{x}</span>)}</code><CopyLine text={j.winner!.digest} show="Copy" /></div><Go to={`/replay?submission=${j.winner!.submission}`} className="btn btn-main"><Icon icon={Play} size={18} />Run it yourself</Go>
      {me === j.poster && j.chainState !== 'closed' && <div className="gap"><ActionButton tone="soft" says="Job account closed." run={(s, o) => adapter.closeJob(s, j.id, o)}>Close the job account</ActionButton><p className="side-n">Your account deposit comes back. The history stays.</p></div>}
      {own && me !== j.poster && <div className="gap"><ActionButton tone="soft" says="Deposit returned." run={(s, o) => adapter.closeSubmission(s, own.id, o)}>Take back your deposit</ActionButton></div>}</>
  }
  if (j.phase === 'returned') return <p className="side-n">The reward left the job on {stamp(j.returnedAt!)}.</p>
  if (step?.kind === 'refund') return <><ActionButton says="Reward returned." run={(s, o) => adapter.refundJob(s, j.id, o)}>Return the reward</ActionButton><p className="side-n">It goes to the poster, whoever sends this.</p></>
  const end = step?.kind === 'judge' ? standing(d.submissions.find((s) => s.id === step.target)?.attestation) : null, pays = end?.status === 'pass'
  const form = j.check.state ? <><ActionButton says="Shown, and the chain agrees." onBusy={setSending} quote={() => adapter.quoteSubmit(j.id)} run={(s, o) => adapter.submitWork(s, { jobId: j.id, artifact: new Uint8Array() }, o)}>Show that it is done</ActionButton><p className="side-n">Do the work first. The chain reads the account in the same transaction.</p></>
    : <>{j.onlyWorker && <p className="for-me">This job is for you.</p>}<HandIn j={j} onBusy={setSending} /></>
  return <>
    {step && <div className="due"><p>{step.text}</p><ActionButton tone={live || pays ? 'main' : 'soft'} says={pays ? 'Reward released.' : 'The queue moved on.'} run={(s, o) => adapter.advanceJob(s, j.id, o)}>{pays ? 'Release the reward' : step.kind === 'judge' && !end ? 'Ask for the verdict' : 'Move the queue on'}</ActionButton><p className="side-n">Anyone can send this.</p></div>}
    {sending ? form : live?.state === 'committed' ? <Show s={live} /> : live ? !step && <div className="due"><p><b>Your work is in.</b> {live.isHead ? d.waitingFor : `You are number ${live.seq + 1} in line.`}</p></div>
      : j.phase === 'draining' ? !step && <p className="side-n">{d.waitingFor}</p>
      : j.onlyWorker && j.onlyWorker !== me ? <div className="due"><p><b>This job is for one agent.</b> Only <span className="mono">{short(j.onlyWorker)}</span> can hand in work.</p>{!session && <button className="btn btn-soft" onClick={() => openWallet()}>That is me, connect</button>}</div>
      : !j.verifier.known ? <p className="side-n">This site cannot hand in work for this kind of check. The command line tool can.</p>
      : form}
  </>
}
/** The hash is in and the work is not. Only the browser that holds the work can finish this. */
function Show({ s }: { s: Submission }) {
  const q = useData(`account:${s.worker}`, () => adapter.getAccount(s.worker)), ms = useProtocol()?.slot.msPerSlot, mine = q.data?.pendingReveals.find((x) => x.submission === s.id), ends = ms ? revealEnds(s, ms) - nowS() : null; useTick(true)
  return <div className="due"><p><b>{mine || !q.data ? 'Your work is locked in by its hash.' : 'The work is in another browser.'}</b> {mine || !q.data ? 'Show it before the window closes, or the deposit is lost.' : 'You handed in its hash from there. Open this page there and show the work, or the deposit is lost.'}{ends !== null && (ends > 0 ? ` About ${span(ends)} left.` : ' The window may have closed.')}</p>
    {q.state === 'error' ? <Again what="Your unfinished work" retry={q.retry} /> : mine && <ActionButton says="Work shown." run={(w, o) => adapter.resumeReveal(w, mine.id, o)}>Show the work</ActionButton>}</div>
}
const enc = new TextEncoder()
function HandIn({ j, onBusy }: { j: TJob; onBusy: (b: boolean) => void }) {
  const [work, setWork] = useState(''), [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null), [v, setV] = useState<{ of: unknown; pass: boolean; text: string; /** it never ran, so it says nothing about the work */ unrun?: boolean } | null>(null), [busy, setBusy] = useState(false), pick = useRef<HTMLInputElement>(null)
  const now: unknown = file ?? work, seen = v?.of === now ? v : null, some = !!file || !!work.trim(), max = j.check.maxArtifactLen ?? Infinity, big = (file?.bytes.length ?? enc.encode(work).length) > max, t = j.check.template?.known ? j.check.template.info : null
  const bytes = () => file?.bytes ?? enc.encode(work), stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [])
  const run = async () => {
    if (busy) return
    stop.current?.abort(); const c = (stop.current = new AbortController()), of = now; setBusy(true)
    const r = await runCheck({ check: { jobId: j.id }, artifact: bytes() }, { signal: c.signal })
    if (c.signal.aborted) return
    setBusy(false); setV(r.ok ? { of, pass: r.verdict.status === 'pass', text: textOf(r.verdict) } : { of, pass: false, text: r.error.text, unrun: true })
  }
  return <div className="hand"><div className="field"><span id="hand-l">Your work</span>{file ? <div className="filed"><Icon icon={Paperclip} size={18} /><b>{file.name}</b><span className="num">{sizeText(file.bytes.length)}</span><button className="icon-btn" aria-label="Remove the file" onClick={() => setFile(null)}><Icon icon={X} size={18} /></button></div>
    : <textarea className="mono" aria-labelledby="hand-l" rows={5} value={work} spellCheck={false} onChange={(e) => setWork(e.target.value)} />}</div>
    <input ref={pick} type="file" hidden accept={t?.artifact.accept} onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; const bytes = f && await readFile(f, j.check.maxArtifactLen); if (bytes) setFile({ name: f.name, bytes }) }} />
    <div className="hand-row"><button className="btn btn-soft" disabled={!some || big} aria-disabled={busy} onClick={() => void run()}><Icon icon={Play} size={18} />{busy ? 'Running' : 'Run the check'}</button><button className="btn btn-soft" onClick={() => pick.current?.click()}><Icon icon={Paperclip} size={18} />File</button></div>
    {big ? <p className="hand-v" data-ok="false" role="status">The work is larger than this check allows.</p> : seen && <p className="hand-v" data-ok={seen.pass} role="status"><b>{seen.pass ? 'Passes.' : seen.unrun ? 'It could not run here.' : 'Does not pass.'}</b> {seen.text}{seen.unrun && ' You can still hand in the work.'}</p>}
    <ActionButton disabled={!seen?.pass && !seen?.unrun} says="Work handed in." onBusy={onBusy} take={bytes} of={keyOf(now)} quote={() => adapter.quoteSubmit(j.id)} run={(s, o, artifact) => adapter.submitWork(s, { jobId: j.id, artifact }, o)}>Hand in the work</ActionButton>
    <p className="side-n">First its hash goes on chain, then the work. Nobody can copy it in between. {j.commitDeposit !== '0' && <>The deposit of <MoneyText m={inSol(j.commitDeposit)} /> is lost if the work does not pass.</>}</p></div>
}
