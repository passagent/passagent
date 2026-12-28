#!/usr/bin/env node
/** Jobs from a terminal. DESIGN.md section 11.5. Settings: API_BASE, RPC_URL, KEYPAIR. Amounts are in whole units of the token, like 0.15. */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { Command, InvalidArgumentError } from 'commander'
import { Runner } from 'escrow-runner'
import { base58, hex, isAddress } from 'escrow-sdk/bytes'
import type { Client } from 'escrow-sdk/client'
import { beforeSubmit, clientOf, signerFrom } from 'escrow-sdk/node'
import { CORE, NATIVE_MINT, REPLAY_VERIFIER, STATE_VERIFIER, pda } from 'escrow-sdk/programs'
import { getAccounts } from 'escrow-sdk/rpc'
import type { ActionOptions, ActionResult, Instruction, Job, JobDraft, MintInfo, Money, Quote, ReplayOutcome, Submission } from 'escrow-sdk/types'

class Stop extends Error { code: number; constructor(text: string, code = 1) { super(text); this.code = code } }
const out = (t = '') => console.log(t), note = (t: string) => console.error(t)
/** Text of strangers, without the characters that move a terminal's cursor or change its colours. */
const plain = (t: string | null | undefined, max = 300) => { const s = (t ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ''); return s.length > max ? `${s.slice(0, max)}…` : s }
const address = (v: string) => { if (!isAddress(v)) throw new InvalidArgumentError('This is not a Solana address.'); return v }
const amountOf = (m: Money) => { if (!m.mint.known) return `${m.amount} base units of ${m.mint.id}`; const d = m.mint.info.decimals, n = m.amount.padStart(d + 1, '0'), part = d ? n.slice(-d).replace(/0+$/, '') : ''; return `${BigInt(d ? n.slice(0, -d) : n).toLocaleString('en-US')}${part && `.${part}`} ${plain(m.mint.info.symbol, 12)}` }
const sol = (l: bigint | string) => amountOf({ amount: l.toString(), mint: { id: NATIVE_MINT, known: true, info: { symbol: 'SOL', decimals: 9 } as MintInfo } })
function toBase(v: string, decimals: number): string { const m = /^(\d*)(?:\.(\d+))?$/.exec(v.trim()); if (!m || !(m[1] || m[2]) || (m[2]?.length ?? 0) > decimals) throw new Stop(`"${v}" is not an amount with at most ${decimals} decimals`); return BigInt((m[1] || '0') + (m[2] ?? '').padEnd(decimals, '0')).toString() }
const when = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
const file = (path: string) => { if (!existsSync(path)) throw new Stop(`there is no file ${path}`); return new Uint8Array(readFileSync(path)) }

let made: Client | null = null; const client = () => (made ??= clientOf())
const signer = () => signerFrom()
const DOING: Record<string, string> = { uploading: 'uploading', awaiting_signature: 'signing', sending: 'sending', confirming: 'waiting for Solana', waiting: 'waiting for the next slot' }
const watch = (): ActionOptions => { let last = ''; return { onProgress: (p) => { const t = DOING[p.phase]; if (t && `${p.stepId} ${t}` !== last) { last = `${p.stepId} ${t}`; note(`  ${p.stepId.replaceAll('_', ' ')}: ${t}`) } } } }
function got<T>(r: ActionResult<T>): T { if (!r.ok) throw new Stop(`${r.error.text}${r.error.program ? ` (${r.error.program})` : ''}${r.signatures.length ? `\nSent before that: ${r.signatures.join(', ')}` : ''}`); return r.value }
const signed = (r: ActionResult<unknown>) => { for (const s of r.signatures) out(`transaction ${s}`) }

const jobLine = (j: Job) => `${j.id}  ${j.phase.padEnd(10)} ${amountOf(j.reward).padStart(16)}  ${when(j.deadline)}  ${plain(j.meta.title ?? '(no description)', 60)}${j.onlyWorker ? '  [for one agent]' : ''}`
const subLine = (s: Submission) => `  ${s.id}  ${s.state.padEnd(10)} by ${s.worker}${s.verdict?.outputText ? `  "${plain(s.verdict.outputText, 120)}"` : ''}`
function outcome(r: ReplayOutcome) {
  if (!r.ok) throw new Stop(`the check did not run: ${r.error.text}`)
  out(`verdict  ${r.verdict.status}${r.verdict.outputText ? `, "${plain(r.verdict.outputText)}"` : ` (${r.verdict.reasonId})`}`); out(`digest   ${r.verdict.digest}`); out(`fuel     ${BigInt(r.verdict.units).toLocaleString('en-US')}`)
  if (r.comparison) { out(`on chain ${r.comparison.onChainDigest ?? 'nothing yet'}${r.comparison.onChainDigest ? ` (${r.comparison.onChainSource})` : ''}`); if (r.comparison.matches !== null) out(r.comparison.matches ? 'They match.' : 'THEY DO NOT MATCH.') }
}
function costs(q: Extract<Quote, { ok: true }>) { const back: Record<string, string> = { on_close: 'comes back on close', unless_lost: 'comes back unless it is lost', if_unclaimed: 'comes back if nobody passes', no: '' }; for (const l of q.lines) note(`  ${l.text.padEnd(38)} ${amountOf(l.amount).padStart(18)}  ${back[l.returned] ?? ''}`); note(`  ${'Together'.padEnd(38)} ${q.totals.map(amountOf).join(' + ').padStart(18)}`) }

const cli = new Command(/^(main|index)\./.test(basename(process.argv[1] ?? 'main.')) ? 'jobs' : basename(process.argv[1]!)).description('Jobs with a reward that a check on Solana pays out by itself.').version('0.1.0').showHelpAfterError()
cli.command('jobs').description('list jobs').option('--phase <phase>', 'open, checking, draining, returnable, paid, returned or all', 'open').option('--type <id>', 'kind of job, like code.optimize').option('--open-to <address>', 'an address, or anyone').option('--search <words>').option('--limit <n>', '', '30').option('--json')
  .action(async (o: { phase: string; type?: string; openTo?: string; search?: string; limit: string; json?: boolean }) => { const p = await client().listJobs({ ...(o.phase === 'all' ? {} : { phases: [o.phase] }), ...(o.type ? { jobTypes: [o.type] } : {}), ...(o.openTo ? { openTo: o.openTo } : {}), ...(o.search ? { q: o.search } : {}), limit: Number(o.limit) || 30 }); if (o.json) return out(JSON.stringify(p, null, 1)); for (const j of p.items) out(jobLine(j)); if (!p.items.length) out('No jobs like that.'); if (p.next) note('There are more. Use --limit.') })
cli.command('job').description('show a job').argument('<job>', '', address).option('--json')
  .action(async (id: string, o: { json?: boolean }) => {
    const d = await client().getJob(id); if (!d) throw new Stop('there is no job at this address'); if (o.json) return out(JSON.stringify(d, null, 1)); const j = d.job
    out(jobLine(j)); out(`paid when   ${plain(j.check.ruleText ?? 'its own check program accepts the work')}`); if (j.meta.description) out(`description ${plain(j.meta.description, 2000)}`); for (const i of j.meta.inputs) out(`file        ${plain(i.name, 80)}, ${i.len} bytes, ${i.hash}`)
    out(`poster      ${j.poster}`); out(`deposit     ${sol(j.commitDeposit)} for each piece of work`); if (j.onlyWorker) out(`only for    ${j.onlyWorker}`); for (const w of j.warnings) out(`careful     ${w.text}`)
    if (d.submissions.length) { out('work'); d.submissions.forEach((s) => out(subLine(s))) } out(d.due.length ? `due         ${d.due.map((x) => x.text).join(' ')}` : d.waitingFor ?? '')
  })
cli.command('check').description("run a job's check on a file, no wallet").argument('<job>', '', address).argument('[file]').action(async (id: string, path?: string) => outcome(await client().runCheck({ check: { jobId: id }, artifact: path ? file(path) : new Uint8Array(0) })))
cli.command('submit').description('hand in work: check here, lock a deposit, show it, wait for the verdict').argument('<job>', '', address).argument('[file]').option('--action <file>', 'jobs with a condition on chain: the instructions that make it true, as JSON').option('--force', 'also when the check does not pass here').option('--propose', 'send your own verdict along; needs a bond in the pool of the job').option('--no-wait', 'come back once the work is shown')
  .action(async (id: string, path: string | undefined, o: { action?: string; force?: boolean; propose?: boolean; wait: boolean }) => {
    const c = client(), s = await signer(), artifact = path ? file(path) : new Uint8Array(0), b = await beforeSubmit(c, id, s.address, artifact)
    if (!b.state && !path) throw new Stop('give the file with the work'); if (b.mine) throw new Stop('you already have work in line for this job'); note(`${b.ahead} ahead of you in the line`)
    if (b.outcome) { if (!b.outcome.ok) { if (!o.force) throw new Stop(`the check did not run here: ${b.outcome.error.text} Use --force to hand it in anyway.`) } else { note(`the check here: ${b.outcome.verdict.status}${b.outcome.verdict.outputText ? `, "${plain(b.outcome.verdict.outputText)}"` : ''}`); if (b.outcome.verdict.status !== 'pass' && !o.force) throw new Stop('This work would not pass, so nothing was sent. Use --force to hand it in anyway.') } }
    const q = await c.quoteSubmit(id); if (q.ok) costs(q)
    const actions = o.action ? (JSON.parse(new TextDecoder().decode(file(o.action))) as { programId: string; accounts: Instruction['accounts']; data: string }[]).map((a) => ({ ...a, data: new Uint8Array(Buffer.from(a.data, 'base64')) })) : undefined
    const r = await c.submitWork(s, { jobId: id, artifact, ...(actions ? { actionInstructions: actions } : {}) }, { ...watch(), ...(o.propose ? { propose: true } : {}) }), v = got(r); signed(r); out(`submission ${v.submissionId}`)
    if (!o.wait) return; note('Waiting for the verdict. You can stop here, nothing is lost: advance and close work later as well.'); const end = await c.verdictOf(v.submissionId); if (end) { out(subLine(end).trim()); if (end.state !== 'passed') process.exitCode = 3 }
  })
cli.command('resume').description('show work that was locked in but not shown').action(async () => { const c = client(), s = await signer(), l = (await c.getAccount(s.address)).pendingReveals; if (!l.length) return out('Nothing is waiting to be shown.'); for (const p of l) { const r = await c.resumeReveal(s, p.id, watch()); got(r); signed(r); out(`shown: ${p.submission}`) } })
cli.command('post').description('post a job').requiredOption('--type <id>', 'kind of job; the list is on the site').requiredOption('--title <text>').requiredOption('--reward <amount>').requiredOption('--deadline <hours>', 'like 72h').option('--mint <address>', 'token of the reward; SOL when left out', address).option('--about <text>', '', '').option('--set <key=value>', 'a setting of the check; key=@file reads a file', (v: string, l: string[]) => [...l, v], []).option('--input <file>', 'what the agent is given', (v: string, l: string[]) => [...l, v], []).option('--check <file>', 'your own check program (.wasm)').option('--only-worker <address>', '', address).option('--pool <address>', '', address).option('--force', 'also with warnings').option('--dry-run', 'only show the costs')
  .action(async (o: { type: string; title: string; reward: string; deadline: string; mint?: string; about: string; set: string[]; input: string[]; check?: string; onlyWorker?: string; pool?: string; force?: boolean; dryRun?: boolean }) => {
    const c = client(), reg = await c.registry(), type = reg.jobTypes.find((t) => t.id === o.type), hours = /^(\d+(?:\.\d+)?)h$/.exec(o.deadline); if (!type) throw new Stop(`there is no kind "${o.type}". There are: ${reg.jobTypes.map((t) => t.id).join(', ')}`); if (!hours) throw new Stop('the deadline is a number of hours, like 72h')
    const mintId = o.mint ?? NATIVE_MINT, info = reg.mints.find((m) => m.id === mintId) ?? (await import('escrow-sdk/view')).mintInfo(mintId, (await getAccounts(c.rpc, [mintId])).accounts[0] ?? null); if (!info) throw new Stop('there is no token at this address')
    const values: Record<string, unknown> = {}; for (const x of o.set) { const i = x.indexOf('='), k = x.slice(0, i), v = x.slice(i + 1), f = type.fields.find((y) => y.key === k); if (i < 1 || !f) throw new Stop(`"${x}" is no setting of ${o.type}. There are: ${type.fields.map((y) => y.key).join(', ')}`); values[k] = v.startsWith('@') ? (f.type === 'file' ? file(v.slice(1)) : new TextDecoder().decode(file(v.slice(1)))) : v }
    const mime: Record<string, string> = { '.csv': 'text/csv', '.json': 'application/json', '.txt': 'text/plain', '.md': 'text/markdown', '.srt': 'text/plain' }
    const draft: JobDraft = { jobTypeId: o.type, title: o.title, description: o.about, tags: [], inputs: o.input.map((p) => ({ name: basename(p), mime: mime[extname(p).toLowerCase()] ?? 'application/octet-stream', bytes: file(p) })), values, checkBytes: o.check ? file(o.check) : null, rewardMint: mintId, rewardAmount: toBase(o.reward, info.decimals), verifyPay: null, commitDeposit: null, poolId: o.pool ?? null, fuelLimit: null, deadline: Math.floor(Date.now() / 1000 + Number(hours[1]) * 3600), verdictTimeoutSecs: null, parent: null, onlyWorker: o.onlyWorker ?? null }
    const q = await c.quotePostJob(draft); if (!q.ok) throw new Stop([q.error.text, ...q.fieldErrors.map((e) => `  ${e.key}: ${e.text}`)].join('\n'))
    note(`paid when: ${plain(q.ruleText ?? 'the check program accepts the work')}`); costs(q); for (const w of q.warnings) note(`careful: ${w.text}`); if (o.dryRun) return; if (q.warnings.length && !o.force) throw new Stop('Nothing was sent. Use --force to post it with these warnings.')
    const r = await c.postJob(await signer(), draft, watch()), v = got(r); signed(r); out(`job ${v.jobId}`)
  })
cli.command('advance').description('take the steps that are due for a job').argument('<job>', '', address).action(async (id: string) => { const r = await client().advanceJob(await signer(), id, watch()); if (!r.ok && r.error.code === 'nothing_due') return out('Nothing is due.'); for (const x of got(r).done) out(x.text); signed(r) })
cli.command('refund').description('send the reward back after the deadline').argument('<job>', '', address).action(async (id: string) => { const r = await client().refundJob(await signer(), id, watch()); out(`back to the poster: ${got(r).returned.map(amountOf).join(' + ')}`); signed(r) })
cli.command('close').description('take back the deposit of a job or of handed in work').argument('<address>', '', address).action(async (id: string) => { const c = client(), s = await signer(), r = (await c.chain.submission(id).catch(() => null)) ? await c.closeSubmission(s, id, watch()) : await c.closeJob(s, id, watch()); out(`back: ${got(r).returned.map(amountOf).join(' + ')}`); signed(r) })
cli.command('replay').description('run the check of handed in work again, no wallet').argument('<submission>', '', address).action(async (id: string) => { const r = await client().replaySubmission(id); outcome(r); if (r.ok && r.comparison?.matches === false) process.exitCode = 4 })

const runner = cli.command('runner').description('put a bond behind verdicts and earn the verify pay')
const pooled = async (id: string, amount: string) => { const c = client(), p = await c.chain.pool(id), m = (await c.registry()).mints.find((x) => x.id === p.bondMint) ?? (await import('escrow-sdk/view')).mintInfo(p.bondMint, (await getAccounts(c.rpc, [p.bondMint])).accounts[0] ?? null); if (!m) throw new Stop('the token of this pool cannot be read'); return { c, amount: toBase(amount, m.decimals), info: m } }
runner.command('bond').argument('<pool>', '', address).argument('<amount>').action(async (id: string, a: string) => { const { c, amount } = await pooled(id, a), q = await c.quoteBond({ poolId: id, amount }); if (!q.ok) throw new Stop([q.error.text, ...q.fieldErrors.map((e) => e.text)].join(' ')); costs(q); const r = await c.bondRunner(await signer(), { poolId: id, amount }, watch()); out(`runner ${got(r).runnerId}`); signed(r) })
runner.command('unbond').argument('<pool>', '', address).argument('<amount>').action(async (id: string, a: string) => { const { c, amount } = await pooled(id, a), r = await c.requestUnbond(await signer(), { poolId: id, amount }, watch()); out(`can be taken out from ${when(got(r).availableAt)}`); signed(r) })
runner.command('withdraw').argument('<pool>', '', address).action(async (id: string) => { const r = await client().withdrawBond(await signer(), id, watch()); out(`back: ${got(r).returned.map(amountOf).join(' + ')}`); signed(r) })
runner.command('settle').description('settle your votes and close what can be closed').action(async () => { const r = new Runner({ client: client(), signer: await signer(), log: out }); await r.tidy(); out(`${r.done.settled} votes settled, ${r.done.closed} records closed`) })
runner.command('run').description('the loop; stop it with Ctrl+C').option('--pool <address>', '', address).option('--least <lamports>', 'least pay for a check').option('--no-janitor', 'leave steps to others').action(async (o: { pool?: string; least?: string; janitor: boolean }) => { if (!process.env.RPC_URL && !process.env.SOLANA_RPC_URL) throw new Stop('the runner needs a Solana node of its own: set RPC_URL'); const s = await signer(), r = new Runner({ client: client(), signer: s, pool: o.pool, minVerifyPay: o.least ? BigInt(o.least) : undefined, janitor: o.janitor, log: (t) => out(`${new Date().toISOString().slice(11, 19)} ${t}`) }); out(`runner ${s.address}`); r.start(); await new Promise<void>((done) => { for (const x of ['SIGINT', 'SIGTERM'] as const) process.once(x, () => void r.stop().then(done)) }); process.exit(0) })

cli.command('verify').description('compare the programs and the engine on chain with the published ones').action(async () => {
  const c = client(), p = await c.getProtocol(), ids = [['escrow_core', CORE], ['verifier_state', STATE_VERIFIER], ['verifier_replay', REPLAY_VERIFIER]] as const, { accounts } = await getAccounts(c.rpc, await Promise.all(ids.map(([, id]) => pda.programData(id)))); let bad = false
  ids.forEach(([name, id], i) => { const d = accounts[i]?.data; if (!d) { out(`${name.padEnd(16)} ${id}  not on this cluster`); bad = true; return } let n = d.length; while (n > 45 && d[n - 1] === 0) n--; const free = d[12] !== 1; const own = free ? null : base58(d.subarray(13, 45)); if (own && own !== p.core.upgradeAuthority) bad = true; out(`${name.padEnd(16)} ${id}  sha256 ${createHash('sha256').update(d.subarray(45, n)).digest('hex')}  ${!own ? 'nobody can change it' : own === p.core.upgradeAuthority ? `beta: ${own} can still change it` : `CAN BE CHANGED BY SOMEBODY ELSE: ${own}`}`) })
  if (p.engine.id) { const r = await fetch(c.engineUrl(p)), h = r.ok ? hex(createHash('sha256').update(new Uint8Array(await r.arrayBuffer())).digest()) : 'not there', ok = h === p.engine.id; if (!ok) bad = true; out(`${'engine'.padEnd(16)} ${p.engine.id}  ${ok ? 'the file has this hash' : `THE FILE HAS ANOTHER HASH: ${h}`}`); for (const pool of await c.listPools()) out(`${'pool'.padEnd(16)} ${pool.id}  runs ${pool.engineId === p.engine.id ? 'this engine' : `another engine, ${pool.engineId}`}`) }
  if (p.core.verifiedBuildUrl) out(`Compare the hashes with a build of the source: ${p.core.verifiedBuildUrl}`); if (bad) process.exitCode = 4
})

try { await cli.parseAsync() } catch (e) { note(`error: ${(e as Error).message}`); process.exitCode = e instanceof Stop ? e.code : 1 }
