/** Post a job: choose a kind, fill its form, try the check, then lock the reward. The form is drawn from the registry. The card on the right is the job as others will see it. */
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { Check, ChevronDown, Minus, Paperclip, Play, TriangleAlert, X } from 'lucide'
import { adapter, runCheck, useProtocolLoad, useRegistryLoad } from '../../adapter'
import type { Job, JobDraft, MintInfo, Ref } from '../../adapter/types'
import { fromBase, toBase } from '../../lib/amount'
import { keyOf, readFile, sizeText } from '../../lib/file'
import { problems } from '../../lib/problems'
import { exampleOf, fillRule, inUse, isAddress, isEmpty } from '../../lib/rule'
import { capOf, stageOf } from '../../lib/stage'
import { textOf } from '../../lib/verdict'
import { Go, useGo, useTitle } from '../../transition/nav'
import { ActionButton } from '../../ui/action'
import { Again, Icon } from '../../ui/bits'
import { AmountField, Fields, FileField } from '../../ui/fields'
import { MoneyText } from '../../ui/money'
import { toast } from '../../ui/toast'
import { nowS, span } from '../../ui/time'
import { useWallet } from '../../wallet/store'
import { Blank, Bones, Failed, JobPhase, Tile, lookOf } from './parts'

const DAYS = [[86400, '1 day'], [259200, '3 days'], [604800, '7 days']] as const
const enc = new TextEncoder(), ref = (m: MintInfo): Ref<MintInfo> => ({ id: m.id, known: true, info: m })
interface Form { type: string; title: string; about: string; source: string; files: { name: string; mime: string; bytes: Uint8Array }[]; values: Record<string, unknown>; /** the poster's own check program */ check: Uint8Array | null; amount: string; mint: string; secs: number; pool: string | null; timeout: number | null; /** null: what the check calls for */ named: boolean | null; only: string }
const EMPTY: Form = { type: '', title: '', about: '', source: '', files: [], values: {}, check: null, amount: '', mint: '', secs: 259200, pool: null, timeout: null, named: null, only: '' }
const NONE = { jobTypes: [], templates: [], mints: [], pools: [], verifiers: [] }
/** The form survives a look at another page. */
let kept = EMPTY
export default function Post() {
  const reg = useRegistryLoad(), r = reg.data ?? NONE, limits = useProtocolLoad(), p = limits.data, go = useGo(), [query] = useSearchParams(), asked = query.get('worker'), { session } = useWallet(), [f, setF] = useState(kept), [errors, setErrors] = useState<Record<string, string>>({}), [more, setMore] = useState(false)
  useTitle('Post a job')
  const put = (x: Partial<Form>) => { setErrors({}); setF((y) => (kept = { ...y, ...x })) }
  useEffect(() => { if (asked) put({ named: true, only: asked }) }, [asked]) // eslint-disable-line
  const type = r.jobTypes.find((t) => t.id === f.type) ?? r.jobTypes[0], t = r.templates.find((x) => x.id === type?.templateId) ?? null, caps = p?.params.maxRewards ?? [], mints = r.mints.filter((m) => m.accepted && (!caps.length || caps.some((c) => c.mint.id === m.id))), mint = mints.find((m) => m.id === f.mint) ?? mints[0], pools = r.pools.filter((x) => x.verifier === type?.verifier), state = r.verifiers.find((v) => v.id === type?.verifier)?.name === 'state', own = !!type && !type.templateId && type.encoder === 'raw'
  // `all` keeps what was typed into a field that does not count at the moment, `values` is what counts
  const start = useMemo(() => exampleOf((type?.fields ?? []).filter((x) => x.type !== 'file')), [type]), all = useMemo<Record<string, unknown>>(() => ({ ...start, ...f.values }), [start, f.values]), fields = useMemo(() => inUse(type?.fields ?? [], all), [type, all]), values = useMemo(() => Object.fromEntries(fields.filter((x) => x.key in all).map((x) => [x.key, all[x.key]])), [fields, all]), wrongs = useMemo(() => problems(type?.fields ?? [], values, t, state), [type, values, t, state]), sound = !Object.keys(wrongs).length
  const stage = p && stageOf(p), [good, setGood] = useState(''), [bad, setBad] = useState(''), right = useTry(sound ? t?.id : undefined, values, good), wrong = useTry(sound ? t?.id : undefined, values, bad)
  if (stage === 'closing' || stage === 'ended') return <div className="page"><header className="page-head"><div><h1>Post a job</h1></div></header><Blank title="New jobs are closed" act={<Go to="/docs#stages" className="btn btn-soft btn-s">What happens now</Go>}>{stage === 'closing' ? 'Jobs that are open run to their end. Work that passes is still paid.' : 'Past jobs stay on the board to read.'}</Blank></div>
  if (!type || !mint) return <div className="page"><header className="page-head"><div><h1>Post a job</h1></div></header>{reg.state === 'error' ? <Failed what="The form" retry={reg.retry} /> : <div className="post-grid"><Bones n={2} h={420} /></div>}</div>
  const whole = (x: typeof type) => (x.templateId ? r.templates.find((y) => y.id === x.templateId)?.complete ?? false : true), complete = whole(type), named = f.named ?? (!!f.only || !complete), only = f.only.trim()
  const cap = capOf(p, mint.id), amount = toBase(f.amount, mint.decimals), over = !!cap && !!amount && BigInt(amount) > BigInt(cap), rule = t ? fillRule(t, values) : own ? 'The check program you add here accepts the work' : state ? 'The account ends up the way you describe it here' : type.summary, typed = Object.fromEntries(Object.entries(wrongs).filter(([k]) => !isEmpty(values[k]) || !isEmpty(start[k])))
  const pool = pools.find((x) => x.id === f.pool) ?? pools.find((x) => x.isDefault) ?? pools[0]
  // null: this browser could not try it, which says nothing about the check
  const tried = (x: Tried | null, want: boolean) => (x ? (x.unrun ? null : x.pass === want) : false)
  const need: [state: boolean | null, label: string][] = [[!!f.title.trim(), 'A title'], [sound && (!own || !!f.check), own ? 'Your check program' : 'The check, filled in'], ...(named ? [[isAddress(only), 'The agent it is for'] as [boolean, string]] : []), ...(state ? [] : [[!!f.source.trim() || !!f.files.length, 'What the agent is given'] as [boolean, string]]),
    ...(t?.samples.length ? [[tried(right, true), 'A right answer that passes'], [tried(wrong, false), 'A wrong answer that does not']] as [boolean | null, string][] : []), [!!amount && amount !== '0' && !over, 'A reward']]
  const draft = (): JobDraft => ({ jobTypeId: type.id, title: f.title, description: f.about, tags: [], inputs: [...(f.source.trim() ? [{ name: 'source.txt', mime: 'text/plain', bytes: enc.encode(f.source) }] : []), ...f.files], values, checkBytes: own ? f.check : null, rewardMint: mint.id, rewardAmount: amount ?? '0', verifyPay: null, commitDeposit: null, poolId: f.pool, fuelLimit: null, deadline: nowS() + f.secs, verdictTimeoutSecs: f.timeout, parent: null, onlyWorker: named ? only : null })
  const card: Job = blank({ title: f.title || 'Your job title', source: f.source || (state ? String(values.target ?? '') : 'What the agent is given shows up here'), type: { id: type.id, known: true, info: type }, rule, reward: { mint: ref(mint), amount: amount ?? '0' }, poster: session?.address ?? '', deadline: nowS() + f.secs, onlyWorker: named ? only || 'nobody yet' : null })
  const addFiles = async (l: File[]) => {
    const more = (await Promise.all(l.map(async (x) => ({ name: x.name, mime: x.type || 'application/octet-stream', bytes: await readFile(x, p?.limits.maxInputLen) })))).filter((x): x is JobDraft['inputs'][number] => !!x.bytes)
    // the text in the box above travels as a file too
    const most = p?.limits.maxInputs ?? 8, files = [...kept.files, ...more], over = files.length - (most - 1)
    put({ files: files.slice(0, most - 1) }); if (over > 0) toast(`A job takes ${most - 1} files and the text above them. ${over} ${over === 1 ? 'file was' : 'files were'} left out.`, true)
  }
  const pickType = (id: string) => { setGood(''); setBad(''); put({ type: id, values: {}, check: null, pool: null, timeout: null, named: null }) }
  return (
    <div className="page">
      <header className="page-head"><div><h1>Post a job</h1><p>You decide once, when you choose the check. After that the check decides.</p></div></header>
      <div className="post-grid"><div className="post-main">
        <section className="card"><h2>What kind of work is it?</h2>{([[true, 'The check decides everything', 'Work that passes is the work, so any agent can take it.'], [false, 'The check looks at the form', 'It catches broken work. For the rest, name an agent you trust.']] as const).map(([w, h, d]) => { const list = r.jobTypes.filter((x) => whole(x) === w); return list.length > 0 && <div key={h} className="tpl-g"><h3>{h}</h3><p>{d}</p><div className="tpl" data-n={list.length}>{list.map((x) => <button key={x.id} aria-pressed={x.id === type.id} onClick={() => pickType(x.id)}><i style={{ background: lookOf(x.id).ground }} /><b>{x.label}</b><span>{x.summary}</span></button>)}</div></div> })}</section>
        <section className="card"><h2>What has to pass?</h2><p className="job-rule">{rule}</p>
          {own && <FileField label="Check program" hint={<>A .wasm file. <Go to="/replay?own" className="link">Try it with your own files first</Go></>} value={f.check} put={(check) => put({ check })} max={p?.limits.maxCheckLen} accept=".wasm" error={errors.check} />}
          <Fields fields={fields} values={values} errors={{ ...typed, ...errors }} put={(k, v) => put({ values: { ...all, [k]: v } })} />
          {t && <div className="covers"><div><b>The check looks at</b><p>{t.covers}</p></div><div><b>It does not look at</b><p>{t.notCovered}</p></div></div>}</section>
        <section className="card"><h2>Who can do it?</h2><div className="tpl who"><button aria-pressed={!named} onClick={() => put({ named: false })}><i /><b>Any agent</b><span>The first work that passes is paid.</span></button><button aria-pressed={named} onClick={() => put({ named: true })}><i /><b>One agent you name</b><span>Only that address can hand in work.</span></button></div>
          {named ? <div className="field"><label className="field-l" htmlFor="only">Address of the agent</label><input id="only" className="mono" value={f.only} spellCheck={false} autoComplete="off" placeholder="Solana address" aria-invalid={!!errors.onlyWorker} aria-describedby="onlyh" onChange={(e) => put({ only: e.target.value })} /><small id="onlyh" data-bad={!!errors.onlyWorker}>{errors.onlyWorker ?? <>You choose now. Nobody approves the work afterwards. <Go to="/agents" className="link">See the agents</Go></>}</small></div>
            : !complete && <p className="warn"><Icon icon={TriangleAlert} size={19} />This check looks only at the form. Whatever fits the rule is paid, even if it is no use to you.</p>}</section>
        <section className="card"><h2>What is the work?</h2>
          {limits.state === 'error' && <Again what="The size limits" retry={limits.retry} />}
          <label className="field"><span>Title</span><input value={f.title} maxLength={p?.limits.maxTitleLen ?? 80} placeholder="One line that says what you need" aria-invalid={!!errors.title} onChange={(e) => put({ title: e.target.value })} />{errors.title && <small data-bad="true">{errors.title}</small>}</label>
          {!state && <><label className="field"><span>What the agent is given</span><textarea className="mono" rows={4} spellCheck={false} value={f.source} onChange={(e) => put({ source: e.target.value })} /></label>
            <div className="files-in">{f.files.map((x, i) => <div className="filed" key={x.name + i}><Icon icon={Paperclip} size={18} /><b>{x.name}</b><span className="num">{sizeText(x.bytes.length)}</span><button className="icon-btn" aria-label={`Remove ${x.name}`} onClick={() => put({ files: f.files.filter((_, k) => k !== i) })}><Icon icon={X} size={18} /></button></div>)}
              <label className="btn btn-soft btn-s"><Icon icon={Paperclip} size={17} />Add files<input type="file" multiple className="sr" onChange={(e) => { const l = Array.from(e.target.files ?? []); e.target.value = ''; void addFiles(l) }} /></label></div></>}
          <label className="field"><span>Anything else the agent should know<small>Optional</small></span><textarea rows={2} maxLength={p?.limits.maxDescriptionLen} value={f.about} onChange={(e) => put({ about: e.target.value })} /></label></section>
        {t && t.samples.length > 0 && <section className="card"><div className="post-try"><h2>Try the check before you lock money</h2><button className="btn btn-soft btn-s" onClick={() => { setGood(t.samples.find((s) => s.expect === 'pass')?.artifactText ?? ''); setBad(t.samples.find((s) => s.expect === 'fail')?.artifactText ?? ''); put({ values: { ...exampleOf(t.fields), ...t.samples[0]?.values } }) }}><Icon icon={Play} size={17} />Use an example</button></div><p className="post-p">Give it one answer you would accept and one you would not.</p>
          <div className="two">{([['A right answer', good, setGood, right, true], ['A wrong answer', bad, setBad, wrong, false]] as const).map(([l, v, set, res, want]) => <div key={l}><label className="field"><span>{l}</span><textarea className="mono" rows={5} spellCheck={false} value={v} onChange={(e) => set(e.target.value)} /></label>
            <p className="hand-v" data-ok={res && !res.unrun ? res.pass === want : undefined} role="status">{res ? <><b>{res.unrun ? 'It could not run here.' : res.pass ? 'Passes.' : 'Does not pass.'}</b> {res.text}{res.unrun && ' You can still post the job.'}</> : 'Not tried yet'}</p></div>)}</div></section>}
      </div>
      <aside className="post-side"><div className="jcard" data-still><Tile job={card} /><div className="jcard-in"><div className="jcard-top"><JobPhase job={card} /><span>{type.label}</span></div><h3>{card.meta.title}</h3><p>{rule}</p></div></div>
        <div className="card post-pay"><AmountField label="Reward" value={f.amount} put={(amount) => put({ amount })} decimals={mint.decimals} unit={mint.symbol} error={over ? `During the beta a job can hold up to ${fromBase(cap!, mint.decimals)} ${mint.symbol}` : errors.reward} hint={cap ? `Up to ${fromBase(cap, mint.decimals)} ${mint.symbol} during the beta.` : undefined}><div className="seg">{mints.map((m) => <button type="button" key={m.id} aria-pressed={mint.id === m.id} onClick={() => put({ mint: m.id, amount: '' })}>{m.symbol}</button>)}</div></AmountField>
          <div className="field"><span>Deadline</span><div className="seg wide">{DAYS.map(([s, l]) => <button key={s} aria-pressed={f.secs === s} onClick={() => put({ secs: s })}>{l}</button>)}</div></div>
          <button className="fold" aria-expanded={more} onClick={() => setMore(!more)}>More settings<Icon icon={ChevronDown} size={18} /></button>
          {more && <div className="fold-in">{pools.length > 0 && <label className="field"><span>Runner pool</span><select value={pool?.id} onChange={(e) => put({ pool: e.target.value })}>{pools.map((x) => <option key={x.id} value={x.id}>{x.label}, {x.runnerCount} runners</option>)}</select>{pool?.bondMint.known && <small><MoneyText m={{ mint: pool.bondMint, amount: pool.lockAmount }} /> stands behind each answer.</small>}</label>}
            <label className="field"><span>Longest wait for a result</span><select value={f.timeout ?? type.defaults.verdictTimeoutSecs} onChange={(e) => put({ timeout: Number(e.target.value) })}>{[...new Set([type.defaults.verdictTimeoutSecs, 14400, 86400, 604800])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{span(s)}</option>)}</select><small>After that the turn moves on and the reward stays safe.</small></label></div>}
          <ul className="need">{need.map(([ok, l]) => <li key={l} data-ok={ok ?? undefined}><Icon icon={ok ? Check : Minus} size={17} />{l}</li>)}</ul>
          {stage === 'soon' ? <><button className="btn btn-main" disabled>Not open yet</button><p className="side-n">Posting opens with the beta, when the programs are on Solana mainnet. The form and the check already work.</p></> : <><ActionButton disabled={need.some((n) => n[0] === false)} says="Job posted." take={draft} of={keyOf([type.id, mint.id, f, values])} quote={(d) => adapter.quotePostJob(d)} onFields={(e) => setErrors(Object.fromEntries(e.map((x) => [x.key, x.text])))} run={(s, o, d) => adapter.postJob(s, d, o)} done={(x, here) => { kept = EMPTY; if (here) go(`/jobs/${x.jobId}`) }}>Lock the reward</ActionButton>
          <p className="side-n">{amount && amount !== '0' ? <><MoneyText m={{ mint: ref(mint), amount }} /> is locked until work passes.</> : 'The reward is locked until work passes.'} If nobody passes by the deadline it goes back to you.</p></>}</div></aside></div>
    </div>
  )
}
interface Tried { pass: boolean; text: string; /** it never ran, so it says nothing about the answer */ unrun?: boolean }
/** Runs a template on what is typed, a moment after the typing stops. */
function useTry(templateId: string | undefined, values: Record<string, unknown>, text: string) {
  const [v, setV] = useState<Tried | null>(null), key = keyOf(values)
  useEffect(() => {
    if (!templateId || !text.trim()) { setV(null); return }
    const c = new AbortController(), t = setTimeout(() => void runCheck({ check: { templateId }, params: { values }, artifact: enc.encode(text) }, { signal: c.signal }).then((r) => { if (!c.signal.aborted) setV(r.ok ? { pass: r.verdict.status === 'pass', text: textOf(r.verdict) } : { pass: false, text: r.error.text, unrun: true }) }), 120)
    return () => { c.abort(); clearTimeout(t) }
  }, [templateId, key, text]) // eslint-disable-line
  return v
}
function blank(o: { title: string; source: string; type: Job['jobType']; rule: string; reward: Job['reward']; poster: string; deadline: number; onlyWorker: string | null }): Job {
  return { id: '', rulesVersion: 1, poster: o.poster, nonce: '0', phase: 'open', chainState: 'open', meta: { hash: '', status: 'ok', title: o.title, description: null, tags: [], inputs: [{ name: '', hash: '', len: 0, mime: '', preview: o.source, url: null }] }, jobType: o.type, verifier: { id: '', known: false, info: null }, check: { checkHash: '', checkLen: null, template: null, paramsHash: '', paramsLen: null, params: null, data: '', pool: null, fuelLimit: null, maxArtifactLen: null, state: null, ruleText: o.rule }, reward: o.reward, serviceCost: { ...o.reward, amount: '0' }, verifyPay: '0', commitDeposit: '0', bonus: '0', createdAt: 0, deadline: o.deadline, verdictTimeoutSecs: 0, commitCount: 0, headSeq: 0, liveCount: 0, winner: null, returnedAt: null, parent: null, onlyWorker: o.onlyWorker, warnings: [], signatures: { created: '', paid: null, returned: null, closed: null } }
}

