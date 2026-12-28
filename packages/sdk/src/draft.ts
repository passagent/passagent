/** From the form of a new job to the bytes that go on chain and into the files. DESIGN.md sections 9 and 12. Nothing here asks a network. */
import { hashOf, isAddress, utf8 } from './bytes.ts'
import { Invalid, encoderOf, inUse, paramsOf, ruleText, units, type Values } from './encoders.ts'
import { readStateCheck, type StateCondition } from './layout.ts'
import { MIN_COMMIT_DEPOSIT, REPLAY_VERIFIER, STATE_VERIFIER } from './programs.ts'
import type { Address, FieldError, FieldSpec, Hex32, JobDraft, MintInfo, ProtocolInfo, Registry, TemplateInfo } from './types.ts'

export interface Built {
  mint: MintInfo; verifyPay: bigint; commitDeposit: bigint; verifier: Address; template: TemplateInfo | null
  /** The poster's own check program. Null when the check is a template's, or none. */
  check: Uint8Array | null
  checkHash: Hex32; params: Uint8Array; paramsHash: Hex32; checkData: Uint8Array
  meta: Uint8Array; inputs: Uint8Array[]
  pool: Address | null; state: StateCondition | null
  fuelLimit: bigint; verdictTimeoutSecs: number; maxArtifactLen: number; ruleText: string | null
}
export type Draft = { ok: true; built: Built } | { ok: false; code: string; errors: FieldError[]; /** The first thing that is wrong outside the fields a form shows. */ text: string | null }
/** Runs a check once to see what it costs. `text` is the sentence it returned. */
export type Measure = (x: { checkHash: Hex32; params: Uint8Array; artifact: Uint8Array; fuelLimit: bigint }) => Promise<{ units: bigint; text: string; reasonId: string } | null>

/** Form values as the parameters of a template. */
export const encodeParams = (fields: FieldSpec[], values: Values): Uint8Array => paramsOf(inUse(fields, values), values)
/** What a replay job's time for a verdict has to leave beyond the two windows of its pool when nobody chose one. */
const SPARE_SECS = 1_800
const amount = (v: string | null) => (typeof v === 'string' && /^\d{1,20}$/.test(v) && BigInt(v) < 1n << 64n ? BigInt(v) : null)
/** Field keys that a form of its own shows next to the input. */
const SHOWN = new Set(['title', 'reward', 'onlyWorker', 'check'])

export async function buildDraft(draft: JobDraft, registry: Registry, protocol: ProtocolInfo, lookMint: (id: Address) => Promise<MintInfo | null>, measure?: Measure): Promise<Draft> {
  const type = registry.jobTypes.find((t) => t.id === draft.jobTypeId), encoder = type && encoderOf(type.encoder), template = type?.templateId ? registry.templates.find((t) => t.id === type.templateId) ?? null : null
  if (!type || !encoder || (type.templateId && !template) || ![STATE_VERIFIER, REPLAY_VERIFIER].includes(type.verifier)) return { ok: false, code: 'unknown_kind', errors: [], text: null }
  const errors: FieldError[] = [], bad = (key: string, code: string, text: string) => { errors.push({ key, code, text }) }, { limits: most, params: chain, defaults } = protocol, now = Math.floor(Date.now() / 1000), replay = type.verifier === REPLAY_VERIFIER

  const title = draft.title.trim(), description = draft.description.trim(), count = (s: string) => [...s].length
  if (!title) bad('title', 'missing', 'Give the job a title.')
  else if (count(title) > most.maxTitleLen) bad('title', 'too_long', `${most.maxTitleLen} characters at most.`)
  if (count(description) > most.maxDescriptionLen) bad('description', 'too_long', `The description may have ${most.maxDescriptionLen.toLocaleString('en-US')} characters at most.`)
  if (draft.tags.length > most.maxTags || draft.tags.some((t) => !/^[a-z0-9-]+$/.test(t) || t.length > most.maxTagLen)) bad('tags', 'invalid', `Up to ${most.maxTags} tags of small letters, digits and dashes, ${most.maxTagLen} characters each.`)
  if (draft.inputs.length > most.maxInputs) bad('inputs', 'too_many', `A job takes ${most.maxInputs} files at most.`)
  for (const f of draft.inputs) if (f.bytes.length > most.maxInputLen) bad('inputs', 'too_long', `${f.name} is larger than a job can take.`)

  const reward = amount(draft.rewardAmount), mint = isAddress(draft.rewardMint) ? await lookMint(draft.rewardMint) : null
  if (!reward) bad('reward', 'missing', 'Set a reward.')
  if (!mint) bad('reward', 'invalid', 'There is no token at this address.')
  else if (!mint.accepted) bad('reward', 'mint_refused', mint.refusedBecause ?? 'This token cannot be locked.')
  // while the programs can still be changed, what one job may hold is limited
  if (reward && mint?.accepted && chain.maxRewards.length && !chain.maxRewards.some((m) => m.mint.id === mint.id && reward <= BigInt(m.amount)))
    bad('reward', 'over_limit', `During the beta a reward can be up to ${chain.maxRewards.map((m) => `${units(BigInt(m.amount), m.mint.info?.decimals ?? 0)} ${m.mint.info?.symbol ?? m.mint.id}`).join(' or ')}.`)
  const verifyPay = replay ? amount(draft.verifyPay ?? defaults.verifyPay) : amount(draft.verifyPay ?? '0')
  if (verifyPay === null) bad('verifyPay', 'invalid', 'The pay for the runner is not an amount.')
  const usual = BigInt(defaults.commitDeposit), least = verifyPay !== null && verifyPay > MIN_COMMIT_DEPOSIT ? verifyPay : MIN_COMMIT_DEPOSIT, commitDeposit = draft.commitDeposit === null ? (usual > least ? usual : least) : amount(draft.commitDeposit)
  if (commitDeposit === null || commitDeposit < least) bad('commitDeposit', 'out_of_range', 'The deposit has to be at least 0.001 SOL and at least what the runner is paid.')
  if (draft.onlyWorker !== null && !isAddress(draft.onlyWorker)) bad('onlyWorker', 'invalid', 'This is not a Solana address.')
  if (draft.parent !== null && !isAddress(draft.parent)) bad('parent', 'invalid', 'The job this one belongs to is not a Solana address.')
  const lead = draft.deadline - now
  if (!Number.isSafeInteger(draft.deadline) || lead < chain.minDeadlineSecs || lead > chain.maxDeadlineSecs) bad('deadline', 'out_of_range', `The deadline has to be between ${Math.round(chain.minDeadlineSecs / 60)} minutes and ${Math.round(chain.maxDeadlineSecs / 86_400)} days from now.`)

  const poolId = replay ? draft.poolId ?? defaults.poolId : null, pool = registry.pools.find((p) => p.id === poolId) ?? null
  if (replay && (!poolId || !isAddress(poolId))) bad('poolId', 'missing', 'There is no pool of runners yet, so nobody could judge this job.')
  const windows = pool ? pool.challengeSecs + pool.voteSecs : 0, verdictTimeoutSecs = draft.verdictTimeoutSecs ?? Math.max(type.defaults.verdictTimeoutSecs, replay ? windows + SPARE_SECS : 0)
  if (!Number.isInteger(verdictTimeoutSecs) || verdictTimeoutSecs < chain.minVerdictTimeoutSecs || verdictTimeoutSecs > chain.maxVerdictTimeoutSecs) bad('verdictTimeoutSecs', 'out_of_range', 'The wait for a result is too short or too long.')
  const cap = BigInt(pool?.maxFuel ?? most.maxFuel), ceiling = cap < BigInt(most.maxFuel) ? cap : BigInt(most.maxFuel)
  let fuelLimit = amount(draft.fuelLimit ?? type.defaults.fuelLimit ?? template?.fuelLimit ?? defaults.fuelLimit) ?? 0n
  if (replay && (fuelLimit <= 0n || fuelLimit > ceiling)) bad('fuelLimit', 'out_of_range', 'The check may use more fuel than the runners of this pool allow.')

  let encoded: ReturnType<typeof encoder.encode> | null = null
  const encode = () => encoder.encode(draft.values, { fields: type.fields, template, checkBytes: draft.checkBytes, pool: poolId, fuelLimit })
  try { encoded = encode() } catch (e) { if (!(e instanceof Invalid)) throw e; for (const x of e.fieldErrors) bad(x.key === 'checkBytes' ? 'check' : x.key, x.code, x.text) }
  // a reference that cannot run would fail every worker, and one that needs much fuel has to be given it
  if (!errors.length && template?.id === 'code.match-reference' && measure && draft.values.reference instanceof Uint8Array) {
    // six times what the sample takes, so that honest work cannot run out
    const r = await measure({ checkHash: template.checkHash, params: encoded!.paramsBytes!, artifact: draft.values.reference, fuelLimit: ceiling > 10_000_000n ? (ceiling - 10_000_000n) / 6n : 1n }), large = 'This takes more fuel than the runners of this pool allow. Use fewer cases or shorter inputs'
    if (r?.reasonId === 'out_of_fuel') bad('reference', 'out_of_range', large)
    // every case matched when the run got as far as comparing the fuel. The reference itself is never cheap enough to pass
    else if (r && !/^Used \d+% of the reference's fuel/.test(r.text)) bad(/^The generator/.test(r.text) ? 'generator' : 'reference', 'invalid', r.text || 'The reference did not get through its own inputs')
    else if (r && draft.fuelLimit === null) { fuelLimit = r.units * 6n + 10_000_000n; encoded = encode() }
  }

  const inputs = draft.inputs.map((f) => ({ name: [...f.name].slice(0, 120).join('').toWellFormed() || 'file', hash: hashOf(f.bytes), len: f.bytes.length, mime: f.mime }))
  const meta = utf8(JSON.stringify({ v: 1, title: title.toWellFormed(), description: description.toWellFormed(), tags: draft.tags, jobType: { id: type.id, version: type.version }, template: template && { id: template.id, version: template.version }, inputs }))
  if (meta.length > most.maxMetaLen) bad('description', 'too_long', 'The title, the description and the file names are too long together.')
  if (!errors.length && !encoded?.checkData) bad('poolId', 'missing', 'There is no pool of runners yet, so nobody could judge this job.')
  if (errors.length) return { ok: false, code: 'validation', errors, text: errors.find((e) => !SHOWN.has(e.key) && !type.fields.some((f) => f.key === e.key))?.text ?? null }

  const e = encoded!, checkData = e.checkData!, params = e.paramsBytes ?? new Uint8Array(0)
  return { ok: true, built: {
    mint: mint!, verifyPay: verifyPay!, commitDeposit: commitDeposit!, verifier: type.verifier, template, check: replay && !template ? draft.checkBytes : null, checkHash: e.checkHash, params, paramsHash: e.paramsHash, checkData, meta, inputs: draft.inputs.map((f) => f.bytes),
    pool: poolId, state: replay ? null : readStateCheck(checkData), fuelLimit: replay ? fuelLimit : 0n, verdictTimeoutSecs, maxArtifactLen: replay ? template?.artifact.maxLen ?? most.maxArtifactLen : 0,
    ruleText: ruleText({ job: { verifier: type.verifier, checkData }, template, params: draft.values }),
  } }
}
