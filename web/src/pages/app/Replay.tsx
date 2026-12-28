/** Run a check in this browser: a sample, the work somebody handed in, or your own files. No wallet needed. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { Check, DoorClosed, DoorOpen, Download, Equal, EqualNot, LoaderCircle, Pencil, Play, RotateCcw, Undo2, Upload } from 'lucide'
import { adapter, runCheck, useData, useProtocolLoad, useRegistryLoad } from '../../adapter'
import type { ReplayOptions, ReplayOutcome, SubmissionDetail, TemplateInfo } from '../../adapter/types'
import { hexToBytes } from '../../lib/figure'
import { keyOf, readFile, sizeText } from '../../lib/file'
import { problems } from '../../lib/problems'
import { exampleOf, fillRule } from '../../lib/rule'
import { textOf } from '../../lib/verdict'
import { Go, useTitle } from '../../transition/nav'
import { ActionButton } from '../../ui/action'
import { Again, Figure, Icon, Tabs } from '../../ui/bits'
import { CopyIcon } from '../../ui/Copy'
import { Fields } from '../../ui/fields'
import { short, useWallet } from '../../wallet/store'
import { Blank, Bones, CopyLine, Failed, ruleOf, titleOf } from './parts'

const enc = new TextEncoder()
const DOING: Record<string, string> = { fetching: 'Fetching the files', hashing: 'Comparing hashes', loading_engine: 'Loading the sandbox', running: 'Running', reading_chain: 'Reading the account', comparing: 'Comparing with the chain' }
/** One run at a time. Starting another stops the one before. */
function useRun() {
  const [out, setOut] = useState<ReplayOutcome | null>(null), [doing, setDoing] = useState<string | null>(null), c = useRef<AbortController | null>(null)
  useEffect(() => () => c.current?.abort(), [])
  const go = useCallback(async (f: (o: ReplayOptions) => Promise<ReplayOutcome>) => {
    c.current?.abort(); const mine = (c.current = new AbortController())
    setDoing('Running')
    const r = await f({ signal: mine.signal, onProgress: (p) => { if (!mine.signal.aborted) setDoing(`${DOING[p.phase] ?? 'Working'}${p.loaded && p.total ? ` ${Math.round((p.loaded / p.total) * 100)}%` : ''}`) } }).catch((): ReplayOutcome => ({ ok: false, error: { code: 'engine_failure', which: null, text: 'The run stopped with an error.' } }))
    // a file that is still on its way when another one has failed must not say so over the result
    if (!mine.signal.aborted) { mine.abort(); setOut(r); setDoing(null) }
  }, [])
  return { out, doing, go, clear: () => { c.current?.abort(); setOut(null); setDoing(null) } }
}

export default function Replay() {
  const [q, setQ] = useSearchParams(), reg = useRegistryLoad(), r = reg.data ?? { templates: [], jobTypes: [] }, sub = q.get('submission'), own = q.has('own'), t = r.templates.find((x) => x.id === q.get('template')) ?? r.templates[0]
  useTitle('Run a check')
  const tabs = [...r.templates.filter((x) => x.samples.length).map((x) => ({ id: x.id, label: r.jobTypes.find((j) => j.templateId === x.id)?.label ?? x.label })), { id: 'own', label: 'Your files' }]
  return (
    <div className="page replay">
      <header className="page-head"><div><h1>Run a check</h1><p>It runs in this browser, without a wallet. Two people who run the same check on the same work get the same 32 bytes.</p></div></header>
      {own && !sub && reg.state === 'error' && <Again what="The list of checks" retry={reg.retry} />}
      {!sub && <div className="replay-tabs"><Tabs label="Check" value={own ? 'own' : t?.id ?? ''} onChange={(id) => setQ(id === 'own' ? { own: '' } : { template: id }, { replace: true, preventScrollReset: true })} items={tabs} /></div>}
      {sub ? <OfSubmission key={sub} id={sub} /> : own ? <OfFiles /> : t ? <OfTemplate key={t.id} t={t} /> : reg.state === 'error' ? <Failed what="The list of checks" retry={reg.retry} /> : <div className="replay-grid"><Bones n={2} h={520} /></div>}
    </div>
  )
}

function OfTemplate({ t }: { t: TemplateInfo }) {
  const good = t.samples.find((s) => s.expect === 'pass'), bad = t.samples.find((s) => s.expect === 'fail')
  const [values, setValues] = useState<Record<string, unknown>>(() => ({ ...exampleOf(t.fields), ...good?.values })), [work, setWork] = useState(good?.artifactText ?? ''), [other, setOther] = useState(''), [of, setOf] = useState('')
  const run = useRun(), now = keyOf([values, work]), first = work === good?.artifactText, wrongs = problems(t.fields, values, t), sound = !Object.keys(wrongs).length
  const go = (w = work) => { if (!sound) return; setOf(keyOf([values, w])); void run.go((o) => runCheck({ check: { templateId: t.id }, params: { values }, artifact: enc.encode(w) }, o)) }
  useEffect(() => { go() }, []) // eslint-disable-line
  const hex = run.out?.ok ? run.out.verdict.digest : '', want = other.trim().toLowerCase().replace(/^0x/, '')
  return <div className="replay-grid">
    <section className="card replay-in"><div><h2>{fillRule(t, values)}</h2><p className="dim">{t.covers}</p></div>
      <Fields fields={t.fields} values={values} errors={wrongs} put={(k, v) => setValues((x) => ({ ...x, [k]: v }))} />
      <label className="field"><span>The work</span><textarea className="mono" rows={5} spellCheck={false} value={work} onChange={(e) => setWork(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go() }} /></label>
      <div className="row"><button className="btn btn-main" disabled={!sound} onClick={() => go()}><Icon icon={Play} size={18} />Run the check</button>
        {good && bad && <button className="btn btn-soft" disabled={!sound} onClick={() => { const w = first ? bad.artifactText : good.artifactText; setWork(w); go(w) }}><Icon icon={first ? Pencil : Undo2} size={18} />{first ? 'Change one character' : 'Put it back'}</button>}</div>
      <label className="field"><span>Compare with another run</span><input className="mono" placeholder="Paste 64 characters" value={other} spellCheck={false} onChange={(e) => setOther(e.target.value)} /></label>
      {want && <Same ok={want === hex} bad={!/^[0-9a-f]{64}$/.test(want)} />}
    </section>
    <Result run={run} stale={!!run.out && of !== now} />
  </div>
}
function Same({ ok, bad }: { ok: boolean; bad?: boolean }) { return <p className="same-as" data-ok={ok} role="status"><Icon icon={ok ? Equal : EqualNot} />{ok ? 'Same result, byte for byte.' : bad ? 'That is not a 32 byte result. It should be 64 characters, 0 to 9 and a to f.' : 'A different result.'}</p> }

function OfSubmission({ id }: { id: string }) {
  const q = useData(`submission:${id}`, () => adapter.getSubmission(id), { submission: id }), run = useRun(), ready = q.state === 'ready' && !!q.data
  const go = useCallback(() => void run.go((o) => adapter.replaySubmission(id, o)), [id]) // eslint-disable-line
  useEffect(() => { if (ready) go() }, [ready, go])
  if (q.state === 'loading') return <div className="replay-grid"><Bones n={2} h={520} /></div>
  if (q.state === 'error') return <Failed what="This work" retry={q.retry} />
  if (!q.data) return <Blank title="No work at this address" act={<Go to="/replay" className="btn btn-soft btn-s">Run a sample instead</Go>}>It may have been typed wrong.</Blank>
  const { submission: s, job: j } = q.data, c = run.out?.ok ? run.out.comparison : null
  return <div className="replay-grid">
    <section className="card replay-in"><div><Go to={`/jobs/${j.id}`} className="from">{titleOf(j)}</Go><h2>{ruleOf(j)}</h2></div>
      <dl className="facts"><div><dt>Handed in by</dt><dd className="mono"><CopyLine text={s.worker} show={short(s.worker, 6)} /></dd></div><div><dt>Hash of the check</dt><dd className="mono"><CopyLine text={j.check.checkHash} show={short(j.check.checkHash, 8)} /></dd></div><div><dt>Hash of the settings</dt><dd className="mono"><CopyLine text={j.check.paramsHash} show={short(j.check.paramsHash, 8)} /></dd></div>
        {s.artifact && <div><dt>Hash of the work</dt><dd className="mono"><CopyLine text={s.artifact.hash} show={short(s.artifact.hash, 8)} /></dd></div>}{s.artifact?.url && <div><dt>The work, {sizeText(s.artifact.len ?? 0)}</dt><dd><a className="copy" href={s.artifact.url} download="work"><Icon icon={Download} size={16} />Save</a></dd></div>}{s.seed && <div><dt>Seed from the chain</dt><dd className="mono"><CopyLine text={s.seed} show={short(s.seed, 8)} /></dd></div>}</dl>
      <p className="dim">Every file is fetched by its hash and checked before it is used. What runs here is what the runners ran.</p>
      <div className="row"><button className="btn btn-main" aria-disabled={!!run.doing} onClick={() => { if (!run.doing) go() }}><Icon icon={RotateCcw} size={18} />Run it again</button></div>
      {c && (c.onChainDigest ? <div className="versus"><span>{c.onChainSource === 'final' ? 'Recorded on chain' : 'Answer of the runner'}</span><code>{c.onChainDigest}</code><Same ok={!!c.matches} />{!c.matches && c.onChainSource === 'proposed' && (s.attestation?.state === 'challenged' ? <p className="dim">The runner got another answer than you, and somebody has objected. The other runners are voting. <Go to="/runners" className="link">See the vote</Go></p> : s.attestation?.state === 'proposed' && <p className="dim">The runner got another answer than you. Until it is final, a runner with a bond in this pool can object. <Go to="/runners" className="link">See the pool</Go></p>)}</div> : <p className="dim">No runner has answered yet, so there is nothing to compare with.</p>)}
      {run.out?.ok && <AsRunner d={q.data} out={run.out} />}
    </section>
    <Result run={run} stale={false} />
  </div>
}
/** With a bond in the job's pool, the same run can be sent as an answer or as an objection. */
function AsRunner({ d, out }: { d: SubmissionDetail; out: Extract<ReplayOutcome, { ok: true }> }) {
  const { session } = useWallet(), me = session?.address ?? '', pool = d.job.check.pool?.id, mine = useData(`runners:of:${me}:${pool}`, () => (me && pool ? adapter.listRunners({ authority: me, pool }).then((p) => p.items[0] ?? null) : Promise.resolve(null)), { types: ['runner.bonded', 'runner.withdrawn'] })
  const s = d.submission, a = s.attestation
  if (!mine.data || s.state !== 'revealed') return null
  if (!a) return <ActionButton says="Answer sent." run={(w, o) => adapter.postVerdict(w, { submissionId: s.id, verdict: out.verdict }, o)}>Send this as my answer</ActionButton>
  if (a.state !== 'proposed' || out.comparison?.matches) return null
  return <ActionButton says="Objection sent." run={(w, o) => adapter.challengeVerdict(w, { submissionId: s.id, verdict: out.verdict }, o)}>Object with this result</ActionButton>
}

function OfFiles() {
  const load = useProtocolLoad(), l = load.data?.limits, max: Record<string, number | undefined> = { check: l?.maxCheckLen, params: l?.maxParamsLen, work: l?.maxArtifactLen }
  const run = useRun(), [f, setF] = useState<Record<string, { name: string; bytes: Uint8Array } | null>>({ check: null, params: null, work: null })
  const slot = (k: string, l: string, hint: string): ReactNode => <label className="drop" data-on={!!f[k]} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void take(k, e.dataTransfer.files[0]) }}><Icon icon={f[k] ? Check : Upload} size={22} /><span><b>{l}</b><small>{f[k] ? `${f[k]!.name}, ${sizeText(f[k]!.bytes.length)}` : hint}</small></span><input type="file" className="sr" onChange={(e) => { void take(k, e.target.files?.[0]); e.target.value = '' }} /></label>
  const take = async (k: string, x?: File) => { const bytes = x && await readFile(x, max[k]); if (bytes) { setF((y) => ({ ...y, [k]: { name: x!.name, bytes } })) } }
  return <div className="replay-grid"><section className="card replay-in"><div><h2>Bring your own check</h2><p className="dim">The files stay in this browser.</p></div>
    {load.state === 'error' && <Again what="The size limits" retry={load.retry} />}
    <div className="drops">{slot('check', 'Check program', 'A .wasm file')}{slot('params', 'Settings', 'Optional')}{slot('work', 'The work', 'Any file the check can read')}</div>
    <div className="row"><button className="btn btn-main" disabled={!f.check || !f.work} aria-disabled={!!run.doing} onClick={() => void (run.doing || run.go((o) => runCheck({ check: { bytes: f.check!.bytes }, params: { bytes: f.params?.bytes ?? new Uint8Array() }, artifact: f.work!.bytes }, o)))}><Icon icon={Play} size={18} />Run the check</button><Go to="/docs#checks" className="btn btn-soft">How to write one</Go></div></section>
    <Result run={run} stale={false} /></div>
}

function Result({ run, stale }: { run: ReturnType<typeof useRun>; stale: boolean }) {
  const v = run.out?.ok ? run.out.verdict : null, e = run.out && !run.out.ok ? run.out.error : null, pass = v?.status === 'pass', hex = v?.digest ?? ''
  return <section className="card replay-out" data-pass={v ? pass : 'none'} data-stale={stale || (!!run.doing && !!v)} aria-live="polite">
    <div className="replay-fig" key={hex}><Figure digest={pass ? hexToBytes(hex) : null} size={380} /></div>
    <div className="verdict"><span><Icon icon={run.doing ? LoaderCircle : v && pass ? DoorOpen : v || e ? DoorClosed : DoorOpen} size={26} /></span><div><b>{run.doing && !v ? 'Running' : e ? 'Could not run' : !v ? 'Ready' : pass ? 'Passed' : 'Not passed'}</b><p>{run.doing ?? (e ? e.text : stale ? 'Something has changed since this run.' : v ? textOf(v) : 'Choose the files and run it.')}</p></div>{run.out?.ok && !run.doing && <small className="num">{Math.max(0.1, run.out.elapsedMs).toFixed(1)} ms</small>}</div>
    <div className="bytes"><code>{(hex || '·'.repeat(64)).match(/.{8}/g)?.map((h, i) => <span key={i}>{h}</span>)}</code>
      <CopyIcon text={hex} label="Copy the result" disabled={!hex} /></div>
  </section>
}
