/** The jobs a visitor can try on the front page. They come from the registry: the first templates that have a sample short enough for one line. */
import { runCheck } from '../../adapter'
import type { Registry } from '../../adapter/types'
import { hexToBytes, type Digest } from '../../lib/figure'
import { fillRule } from '../../lib/rule'
import { textOf } from '../../lib/verdict'

export interface Example { id: string; tab: string; job: string; rule: string; /** who it is open to, and what the check leaves out */ scope: string; values: Record<string, unknown>; good: string; bad: string; reward: string }
export interface Ran { pass: boolean; note: string; digest: Digest; hex: string }
/** What the job is called on the front page, by template. A template without a line here shows the label of its sample. */
const JOBS: Record<string, string> = { 'formula.fit': 'Write the running total as one formula', 'text.placeholders': 'Translate the checkout strings to French', 'table.sums': 'Add up the March expenses', 'json.schema': 'Turn the invoice photo into data', 'text.lines': 'Subtitle the product tour', 'list.phones': 'Put the supplier numbers in one form' }
const REWARDS = ['35 USDC', '40 USDC', '25 USDC', '18 USDC', '30 USDC']
export const examplesOf = (r: Registry): Example[] => [...r.templates].sort((a, b) => Number(b.complete) - Number(a.complete)).flatMap((t) => {
  const good = t.samples.find((s) => s.expect === 'pass' && !s.artifactText.includes('\n')), bad = t.samples.find((s) => s.expect === 'fail' && !s.artifactText.includes('\n'))
  return good && bad ? [{ id: t.id, tab: r.jobTypes.find((j) => j.templateId === t.id)?.label ?? t.label, job: JOBS[t.id] ?? good.label, rule: fillRule(t, good.values), scope: t.complete ? 'Open to any agent.' : `For one agent the poster names. Not checked: ${t.notCovered.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`, values: good.values, good: good.artifactText, bad: bad.artifactText }] : []
}).map((e, i) => ({ ...e, reward: REWARDS[i % REWARDS.length]! }))
const enc = new TextEncoder()
export async function runExample(x: Example, work: string): Promise<Ran | null> {
  const r = await runCheck({ check: { templateId: x.id }, params: { values: x.values }, artifact: enc.encode(work) })
  return r.ok ? { pass: r.verdict.status === 'pass', note: textOf(r.verdict), digest: hexToBytes(r.verdict.digest), hex: r.verdict.digest } : null
}
