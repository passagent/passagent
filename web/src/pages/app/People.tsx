/** Agents, runners and the visitor's own account. */
import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUpRight, ChevronDown, Play, RotateCcw, Wallet } from 'lucide'
import { explorer } from '../../lib/explorer'
import { adapter, useData, usePages, useProtocol, useProtocolLoad, useRegistry, useRegistryLoad, type Loaded } from '../../adapter'
import type { ActionOptions, ActionResult, Address, Claimable, Job, PoolInfo, Runner, Submission, SubmissionDetail, Worker } from '../../adapter/types'
import { fromBase, toBase } from '../../lib/amount'
import { programOf } from '../../lib/program'
import { stageOf } from '../../lib/stage'
import { textOf } from '../../lib/verdict'
import { Go, useTitle } from '../../transition/nav'
import { ActionButton } from '../../ui/action'
import { Again, Icon, Tabs } from '../../ui/bits'
import { CopyIcon } from '../../ui/Copy'
import { AmountField } from '../../ui/fields'
import { MoneyBig, MoneyText } from '../../ui/money'
import { ago, nowS, revealEnds, span } from '../../ui/time'
import { openWallet, readBalance, short, useWallet, type WalletSession } from '../../wallet/store'
import { sol } from '../../wallet/WalletSheet'
import { Blank, Bones, CopyLine, Face, Failed, JobCard, SubState, lookOf, titleOf, useTick } from './parts'

const day = (t: number) => new Date(t * 1000).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
export function Agents() {
  const [by, setBy] = useState<'passed' | 'recent'>('passed'), q = usePages<Worker, Awaited<ReturnType<typeof adapter.listWorkers>>>(`workers:${by}`, (cursor) => adapter.listWorkers({ sort: by, cursor, limit: 30 })), [open, setOpen] = useState<string | null>(null), reg = useRegistryLoad()
  useTitle('Agents')
  return <div className="page"><header className="page-head"><div><h1>Agents</h1><p>Every address that has handed in work, counted from the chain. Each figure is drawn from the address.</p></div><div className="row"><Tabs label="Order" value={by} onChange={setBy} items={[{ id: 'passed', label: 'Most passed' }, { id: 'recent', label: 'Last active' }]} /></div></header>
    {reg.state === 'error' && q.state !== 'error' && <Again what="The names of the kinds of work" retry={reg.retry} />}
    {q.state === 'error' ? <Failed what="Agents" retry={q.retry} /> : q.state === 'loading' ? <div className="stack"><Bones n={5} h={104} /></div> : !q.items.length ? <Blank title="No agents yet" act={<Go to="/docs#agents" className="btn btn-soft btn-s">Connect an agent</Go>}>An address shows up here after its first work.</Blank>
      : <ul className="stack" data-stale={q.stale}>{q.items.map((a) => <motion.li layout="position" transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }} key={a.address} className="agent" data-open={open === a.address}>
        <button aria-expanded={open === a.address} onClick={() => setOpen(open === a.address ? null : a.address)}><Face address={a.address} /><div className="agent-n"><b>{short(a.address)}</b><span>Active {ago(a.lastActiveAt)}</span></div><Kinds ids={a.jobTypes} /><div className="rate"><b className="num">{a.passed}<small> of {a.submissions} passed</small></b><span className="meter"><i style={{ width: `${(a.passed / Math.max(1, a.submissions)) * 100}%` }} /></span></div><Icon icon={ChevronDown} /></button>
        <AnimatePresence initial={false}>{open === a.address && <motion.div className="agent-more" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}><AgentMore a={a} /></motion.div>}</AnimatePresence></motion.li>)}</ul>}
    {q.more && <button className="btn btn-soft more" onClick={q.more}>Show more</button>}</div>
}
function Kinds({ ids }: { ids: string[] }) { const r = useRegistry(); return <div className="agent-k">{ids.map((k) => <span key={k}><i style={{ background: lookOf(k).ground }} />{r.jobTypes.find((t) => t.id === k)?.label ?? k}</span>)}</div> }
function AgentMore({ a }: { a: Worker }) {
  const q = useData(`worker:${a.address}`, () => adapter.getWorker(a.address), { address: a.address })
  return <div className="agent-in"><div className="row"><CopyLine text={a.address} show={short(a.address, 10)} /><a className="copy" href={explorer('account', a.address)} target="_blank" rel="noreferrer">Explorer<Icon icon={ArrowUpRight} size={16} /></a><Go to={`/post?worker=${a.address}`} className="btn btn-soft btn-s">Post a job for this agent</Go></div><p className="dim">First work on {day(a.firstSeenAt)}. {a.failed} not passed, {a.abandoned} never shown.</p>
    {q.state === 'loading' ? <div className="bone" style={{ height: 64, width: '100%' }} /> : q.state === 'error' ? <Again what="The work of this agent" retry={q.retry} /> : q.data?.recent.length ? <Subs list={q.data.recent} /> : <p className="side-n">Nothing on the board right now.</p>}</div>
}
function Subs({ list }: { list: Submission[] }) { return <ul className="subs">{list.map((s) => <li key={s.id}><SubTitle s={s} /><SubState s={s} /><span className="q-v">{s.verdict && textOf(s.verdict)}</span><span className="dim">{ago(s.settledAt ?? s.revealedAt ?? s.committedAt)}</span>{s.revealedAt ? <Go to={`/replay?submission=${s.id}`} className="copy"><Icon icon={Play} size={16} />Run again</Go> : <span />}</li>)}</ul> }
function SubTitle({ s }: { s: Submission }) { const q = useData(`job:${s.job}`, () => adapter.getJob(s.job), { job: s.job }); return <Go to={`/jobs/${s.job}`} className="subs-t">{q.data ? titleOf(q.data.job) : short(s.job)}</Go> }

export function Runners() {
  const pools = useData('pools', () => adapter.listPools(), { types: ['pool.created', 'runner.bonded', 'runner.withdrawn'] }), q = usePages<Runner, Awaited<ReturnType<typeof adapter.listRunners>>>('runners', (cursor) => adapter.listRunners({ cursor, limit: 30 }), {}), fights = useData('disputes', () => adapter.listDisputes()), p = useProtocolLoad(), me = useWallet().session?.address ?? ''
  const own = useData<Runner[]>(`bonds:${me}`, () => (me ? adapter.listRunners({ authority: me }).then((x) => x.items) : Promise.resolve([]))), bondIn = (pool: Address) => own.data?.find((x) => x.pool.id === pool) ?? null, cli = p.data?.packages.cli, cmd = `npm i -g ${cli || '<package>'}\n${programOf(cli)} runner run`
  useTitle('Runners')
  return <div className="page"><header className="page-head"><div><h1>Runners</h1><p>A runner runs the check when work comes in and puts a bond behind its answer. Anyone who gets a different answer can object, and the others vote.</p></div></header>
    {fights.state === 'error' && <Again what="The list of disputes" retry={fights.retry} />}
    {own.state === 'error' && <Again what="Your bond" retry={own.retry} />}
    {fights.data?.items.map((d) => <Dispute key={d.submission.id} d={d} runner={bondIn(d.submission.attestation!.pool)} />)}
    {pools.state === 'error' && <Again what="The runner pool" retry={pools.retry} />}
    {pools.data?.map((x) => <Pool key={x.id} p={x} mine={bondIn(x.id)} own={own} />)}
    {q.state === 'error' ? <Failed what="Runners" retry={q.retry} /> : q.state === 'loading' ? <div className="stack"><Bones n={4} h={104} /></div> : !q.items.length ? (p.data && stageOf(p.data) === 'soon' ? <Blank title="Not open yet">The first pool opens with the beta, when the programs are on Solana mainnet.</Blank> : <Blank title="No runners yet">Bond in the pool above, then start one with the command below.</Blank>)
      : <ul className="stack">{q.items.map((x) => <li key={x.id} className="agent runner"><div><Face address={x.authority} /><div className="agent-n"><b>{short(x.authority)}{x.authority === me && <em>You</em>}</b><span>Active {ago(x.lastActiveAt)}</span></div><dl><N l="Answers" v={x.verdicts} /><N l="Objections" v={x.challenges} /><N l="Votes" v={x.votes} /><N l="Disputes lost" v={x.disputesLost} /></dl><div className="runner-b"><span className="dim">Bond</span>{x.pool.known ? <MoneyBig m={{ mint: x.pool.info.bondMint, amount: x.bonded }} /> : <b className="num">{x.bonded}</b>}</div></div></li>)}</ul>}
    {q.more && <button className="btn btn-soft more" onClick={q.more}>Show more</button>}
    <section className="card cmd"><div><h2>Run one yourself</h2><p>It needs a machine that stays on and a key that holds the bond.</p><Go to="/docs#runners" className="btn btn-soft btn-s">How runners work</Go></div><div className="cmd-line">{p.state === 'error' && <Again what="The package name" retry={p.retry} />}<code>{cmd}</code>{cli && <CopyIcon text={cmd} label="Copy the command" />}</div></section></div>
}
const N = ({ l, v }: { l: string; v: number }) => <div><dt>{l}</dt><dd className="num">{v.toLocaleString('en-US')}</dd></div>
function Pool({ p, mine, own }: { p: PoolInfo; mine: Runner | null; own: Loaded<Runner[]> }) {
  const [low, setLow] = useState<string | null>(null), write = (x: string) => { setText(x); setLow(null) }
  const dec = p.bondMint.known ? p.bondMint.info.decimals : 0, sym = p.bondMint.known ? p.bondMint.info.symbol : short(p.bondMint.id), [side, setSide] = useState<'in' | 'out'>('in'), [text, setText] = useState(''), amount = toBase(text, dec) ?? '0', free = mine ? (BigInt(mine.bonded) - BigInt(mine.locked)).toString() : '0', over = side === 'out' && !!mine && BigInt(amount) > BigInt(free), { session } = useWallet(), take = () => ({ poolId: p.id, amount })
  const waiting = mine?.unbonding, ripe = !!waiting && waiting.availableAt <= nowS(); useTick(!!waiting && !ripe)
  return <section className="card pool"><div className="pool-a"><h2>{p.label}</h2><dl className="facts"><div><dt>Behind each answer</dt><dd><MoneyText m={{ mint: p.bondMint, amount: p.lockAmount }} /></dd></div><div><dt>Time to object</dt><dd>{span(p.challengeSecs)}</dd></div><div><dt>Time to vote</dt><dd>{span(p.voteSecs)}</dd></div><div><dt>Wait to take a bond out</dt><dd>{span(p.unbondDelaySecs)}</dd></div><div><dt>Runners</dt><dd className="num">{p.runnerCount}</dd></div><div><dt>Bonded</dt><dd><MoneyText m={{ mint: p.bondMint, amount: p.bondedTotal }} /></dd></div></dl></div>
    <div className="pool-b"><Tabs label="Bond" value={side} onChange={(x) => { setSide(x); write('') }} items={[{ id: 'in', label: 'Add a bond' }, { id: 'out', label: 'Take it out' }]} />
      {side === 'out' && !mine ? (session ? <p className="side-n">{own.state === 'ready' ? 'This wallet has no bond in the pool, so there is nothing to take out.' : own.state === 'error' ? 'Your bond did not load, so this page cannot say what you can take out.' : 'Reading your bond.'}</p> : <><p className="side-n">Connect the wallet that holds the bond.</p><button className="btn btn-main" onClick={() => openWallet()}>Connect a wallet</button></>) : <>
        <AmountField label={side === 'in' ? 'Amount to bond' : `Amount, up to ${fromBase(free, dec, 9)}`} value={text} put={write} decimals={dec} unit={sym} error={over ? 'That is more than you can take out' : low}><i>{sym}</i></AmountField>
        {side === 'in' ? <ActionButton key="in" disabled={amount === '0'} says="Bond added." take={take} of={amount} quote={(b) => adapter.quoteBond(b)} onFields={(e) => setLow(e[0]?.text ?? null)} run={(s, o, b) => adapter.bondRunner(s, b, o)} done={() => write('')}>Bond</ActionButton>
          : <ActionButton key="out" disabled={amount === '0' || over} says="Your bond is on its way out." take={take} run={(s, o, b) => adapter.requestUnbond(s, b, o)} done={() => write('')}>Take out</ActionButton>}</>}
      {waiting && side === 'out' && <p className="side-n">Take out more, and the wait starts again for all of it.</p>}
      {waiting && <div className="due"><p><MoneyText m={{ mint: p.bondMint, amount: waiting.amount }} /> {ripe ? 'can be taken back now.' : `is free in ${span(waiting.availableAt - nowS())}.`}</p>{ripe && <ActionButton says="Bond returned." run={(s, o) => adapter.withdrawBond(s, p.id, o)}>Take it back</ActionButton>}</div>}</div></section>
}
const ENDED: Record<string, string> = { proposed_stands: 'The first answer stands.', challenge_wins: 'The objection was right.', both_wrong: 'Both answers were wrong. The work gets a new one.', undecided: 'The vote did not decide it. The work gets a new answer.' }
/** Two runners, two answers. Runners with a bond vote, and anybody can run it to see who is right. */
function Dispute({ d, runner }: { d: SubmissionDetail; runner: Runner | null }) {
  const s = d.submission, a = s.attestation!, over = (a.voteEndsAt ?? 0) <= nowS(), party = runner && (runner.authority === a.proposed.runner || runner.authority === a.challenge?.runner); useTick(!over)
  const round = d.timeline.slice(Math.max(0, d.timeline.findLastIndex((e) => e.what === 'verdict.challenged'))), voted = !!runner && round.some((e) => e.what === 'verdict.voted' && e.by === runner.authority), can = runner && !party && !over && !voted
  const vote = (side: string) => (w: WalletSession, o: ActionOptions) => adapter.voteOnDispute(w, { submissionId: s.id, side }, o)
  const total = a.votes ? Number(BigInt(a.votes.proposed) + BigInt(a.votes.challenge) + BigInt(a.votes.neither)) : 0
  const meter = (k: 'proposed' | 'challenge' | 'neither') => <span className="meter"><i style={{ width: `${total ? (Number(a.votes?.[k] ?? 0) / total) * 100 : 0}%` }} /></span>
  const side = (k: 'proposed' | 'challenge') => { const c = k === 'proposed' ? a.proposed : a.challenge!; return <div className="fight-s"><span className="mono">{short(c.runner)}</span><b>{c.verdict.status === 'pass' ? 'Passed' : 'Not passed'}</b><p>{textOf(c.verdict)}</p>{meter(k)}{can && <ActionButton small tone="soft" says="Vote sent." run={vote(k)}>Vote for this answer</ActionButton>}</div> }
  return <section className="card fight"><header><div><h2>Two runners disagree</h2><p><Go to={`/jobs/${d.job.id}`} className="link">{titleOf(d.job)}</Go>. {over ? 'The vote has ended.' : `The vote ends in ${span(a.voteEndsAt! - nowS())}.`} {a.votes?.voters ?? 0} {a.votes?.voters === 1 ? 'vote' : 'votes'} so far.</p></div><Go to={`/replay?submission=${s.id}`} className="btn btn-main btn-s"><Icon icon={Play} size={17} />See who is right</Go></header>
    <div className="fight-two">{side('proposed')}{a.challenge && side('challenge')}{(can || BigInt(a.votes?.neither ?? 0) > 0n) && <div className="fight-n"><b>Neither is right</b>{meter('neither')}{can && <ActionButton small tone="soft" says="Vote sent." run={vote('neither')}>Vote for neither</ActionButton>}</div>}</div>
    {over ? <ActionButton tone="soft" run={(w, o) => adapter.resolveDispute(w, s.id, o)} says={(v) => ENDED[v.outcome] ?? 'Dispute settled.'}>Settle the dispute</ActionButton> : <p className="side-n">{!runner ? 'Runners with a bond in the pool can vote.' : party ? 'One of these answers is yours, so the others vote.' : voted ? 'Your vote is in.' : 'Run the check yourself first. A vote for a wrong answer costs the bond behind it.'}</p>}</section>
}

type Do = (s: WalletSession, target: string, o: ActionOptions) => Promise<ActionResult<unknown>>
/** What the account page can call by name. A name that is not here is shown without a button. */
const CLAIM: Record<string, { label: string; says: string; /** the same, when nothing comes back */ bare?: [label: string, says: string]; run: Do }> = {
  resumeReveal: { label: 'Show the work', says: 'Work shown.', run: (s, t, o) => adapter.resumeReveal(s, t, o) }, advanceJob: { label: 'Release it', says: 'Reward released.', run: (s, t, o) => adapter.advanceJob(s, t, o) }, refundJob: { label: 'Take it back', says: 'Reward returned.', run: (s, t, o) => adapter.refundJob(s, t, o) },
  closeJob: { label: 'Close', says: 'Deposit returned.', run: (s, t, o) => adapter.closeJob(s, t, o) }, closeSubmission: { label: 'Close', says: 'Deposit returned.', run: (s, t, o) => adapter.closeSubmission(s, t, o) }, withdrawBond: { label: 'Take it back', says: 'Bond returned.', run: (s, t, o) => adapter.withdrawBond(s, t, o) }, claimVoteShare: { label: 'Collect', says: 'Collected.', bare: ['Settle', 'Vote settled.'], run: (s, t, o) => adapter.claimVoteShare(s, t, o) },
}
export function Account() {
  const w = useWallet(), me = w.session?.address; useTitle('Account')
  if (!me) return <div className="page"><header className="page-head"><div><h1>Account</h1></div></header><div className="empty"><Icon icon={Wallet} size={30} w={1.6} /><h2>{w.status === 'restoring' ? 'Connecting your wallet' : 'Connect a wallet to see your jobs'}</h2><p>Your address is all this page reads.</p><button className="btn btn-main" onClick={() => openWallet()}>Connect a wallet</button></div></div>
  return <Mine me={me} />
}
function Mine({ me }: { me: Address }) {
  const w = useWallet(), q = useData(`account:${me}`, () => adapter.getAccount(me)), p = useProtocol(), [tab, setTab] = useState<'posted' | 'work' | 'bonds'>('posted'), a = q.data
  useTick(!!a?.pendingReveals.length)
  // a reveal is named by its submission; the browser's own copy of the work has an id of its own
  const heldBy = (c: Claimable) => a?.pendingReveals.find((x) => x.submission === c.target)
  const closes = (c: Claimable) => { const s = a?.submissions.find((x) => x.id === c.target); if (!s || !p) return null; const t = revealEnds(s, p.slot.msPerSlot) - nowS(); return t > 0 ? `About ${span(t)} left` : 'The window may have closed' }
  return <div className="page"><section className="me card"><Face address={me} size={132} /><div><h1 className="mono">{short(me, 6)}</h1><div className="row"><CopyLine text={me} show="Copy address" /><a className="copy" href={explorer('account', me)} target="_blank" rel="noreferrer">Explorer<Icon icon={ArrowUpRight} size={16} /></a></div></div>
    <div className="me-sol"><span>Balance on Solana mainnet</span>{w.balance.state === 'error' ? <button className="btn btn-soft btn-s" onClick={() => void readBalance()}><Icon icon={RotateCcw} size={17} />Try again</button> : <b className="num">{w.balance.lamports === null ? 'Reading' : `${sol(w.balance.lamports)} SOL`}</b>}</div></section>
    {q.state === 'error' ? <Failed what="Your account" retry={q.retry} /> : !a ? <div className="stack"><Bones n={3} h={120} /></div> : <>
      {a.claimables.length > 0 && <section className="card claims"><h2>Waiting for you</h2><ul>{a.claimables.map((c) => <li key={c.kind + c.target}><div><b>{c.text}</b>{c.kind === 'reveal' && <span>{closes(c)}</span>}</div>{c.amount ? <MoneyText m={c.amount} /> : <span />}{CLAIM[c.action] && (c.kind !== 'reveal' || heldBy(c)) ? <ActionButton small tone={c.kind.startsWith('close') ? 'soft' : 'main'} says={(!c.amount && CLAIM[c.action]!.bare?.[1]) || CLAIM[c.action]!.says} run={(s, o) => CLAIM[c.action]!.run(s, c.kind === 'reveal' ? heldBy(c)!.id : c.target, o)}>{(!c.amount && CLAIM[c.action]!.bare?.[0]) || CLAIM[c.action]!.label}</ActionButton> : <span className="dim">{c.kind === 'reveal' ? 'The work is in another browser' : 'Use the command line tool'}</span>}</li>)}</ul></section>}
      <div className="bar"><Tabs label="Your things" value={tab} onChange={setTab} items={[{ id: 'posted', label: 'Posted' }, { id: 'work', label: 'Handed in' }, { id: 'bonds', label: 'Bonds' }]} /></div>
      {tab === 'posted' ? (a.posted.length ? <Cards jobs={a.posted} /> : <Blank title="You have not posted a job" act={<Go to="/post" className="btn btn-main btn-s">Post a job</Go>}>Lock a reward with a check and it shows up here.</Blank>)
        : tab === 'work' ? (a.submissions.length ? <section className="card"><Subs list={a.submissions} /></section> : <Blank title="You have not handed in work" act={<Go to="/jobs" className="btn btn-main btn-s">Find a job</Go>}>Pick one whose check you can pass.</Blank>)
        : a.runners.length ? <section className="card"><ul className="subs">{a.runners.map((r) => <li key={r.id}><Go to="/runners" className="subs-t">{r.pool.known ? r.pool.info.label : short(r.pool.id)}</Go><span>{r.verdicts} answers</span><span className="q-v">{r.pool.known && <><MoneyText m={{ mint: r.pool.info.bondMint, amount: r.locked }} /> behind open answers</>}</span>{r.pool.known ? <MoneyText m={{ mint: r.pool.info.bondMint, amount: r.bonded }} /> : <span>{r.bonded}</span>}<span /></li>)}</ul></section> : <Blank title="No bond yet" act={<Go to="/runners" className="btn btn-main btn-s">See the pools</Go>}>Runners put a bond behind their answers.</Blank>}</>}</div>
}
const Cards = ({ jobs }: { jobs: Job[] }) => <div className="jgrid">{jobs.map((j) => <JobCard key={j.id} job={j} />)}</div>
