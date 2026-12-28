// The TypeScript block of docs/INTERFACE.md, section 5, as it stands there. Change the document first, then run `node tools/types.ts`.

/* ---------- primitives ---------- */

/** Base58 address. Native SOL as a mint is '11111111111111111111111111111111'. */
export type Address = string
/** 32 bytes as 64 lowercase hex characters. */
export type Hex32 = string
/** Decimal string of base units, for example lamports. No sign, no separators. */
export type Amount = string
/** Unsigned 64 bit integer as a decimal string. */
export type U64 = string
/** Whole seconds since 1970 UTC. */
export type UnixTime = number
export type Slot = number
/** Base58 transaction signature. */
export type Signature = string

/** A pointer into a registry. known == false is the "unknown kind" state: show id, keep the row. */
export type Ref<T> = { id: string; known: true; info: T } | { id: string; known: false; info: null }

export interface Money { mint: Ref<MintInfo>; amount: Amount }
export interface Page<T> { items: T[]; next: string | null; asOfSlot: Slot }
/** Well-known codes: 'custom_check', 'open_partial_check', 'unknown_verifier', 'unknown_pool', 'mint_unlisted', 'mint_can_freeze',
 *  'reward_exceeds_bond', 'timeout_too_short', 'condition_already_true', 'trivial_work_passes'. An unknown code is shown with its text. */
export interface Warning { code: string; text: string }

/* ---------- protocol and registries ---------- */

export interface Health { ok: boolean; version: string; slot: Slot; indexedSlot: Slot; lagSlots: number }

export interface ProtocolInfo {
  /** 'mainnet-beta' | 'devnet' | 'localnet' */
  cluster: string
  core: {
    programId: Address
    rulesVersion: number
    /** null: nobody can change the program. Otherwise the address that can. */
    upgradeAuthority: Address | null
    /** 'verified' | 'unverified' | 'unknown' */
    verifiedBuild: string
    verifiedBuildUrl: string | null
    sourceUrl: string | null
    sourceCommit: string | null
    /** False while the programs are not on this cluster yet, and again after they were closed. Reads and check runs work then, and every action answers `not_open`. */
    live: boolean
    /** Since when the programs take no new jobs, null while they do. Open jobs go on to their end. */
    closedAt: UnixTime | null
  }
  params: {
    /** Snapshot value for new jobs, in basis points of the reward. */
    serviceBps: number
    revealSlots: number
    artifactGraceSecs: number
    minDeadlineSecs: number
    maxDeadlineSecs: number
    minVerdictTimeoutSecs: number
    maxVerdictTimeoutSecs: number
    /** The largest reward per token while the programs can still be changed. A token that is not in the list cannot be a reward then. Empty: no limit.
     *  Kept by the server, the site and the tools; the programs themselves have no such limit. */
    maxRewards: Money[]
  }
  limits: {
    maxMetaLen: number
    maxCheckLen: number
    maxParamsLen: number
    maxArtifactLen: number
    maxOutputLen: number
    maxFuel: U64
    maxTitleLen: number
    maxDescriptionLen: number
    maxTags: number
    maxTagLen: number
    /** Source files a job may carry, and the size of each. */
    maxInputs: number
    maxInputLen: number
  }
  engine: { id: Hex32; version: string; url: string; len: number }
  defaults: { poolId: Address | null; verifyPay: Amount; commitDeposit: Amount; fuelLimit: U64; deadlineSecs: number }
  slot: { current: Slot; msPerSlot: number }
  /** null until the token exists. */
  tokenMint: Address | null
  /** Full URL of the project's X account. It becomes public together with tokenMint, null before that. */
  xUrl: string | null
  packages: { sdk: string; cli: string; mcp: string }
}

export interface Registry {
  version: number
  updatedAt: UnixTime
  verifiers: VerifierInfo[]
  pools: PoolInfo[]
  mints: MintInfo[]
  templates: TemplateInfo[]
  jobTypes: JobTypeInfo[]
}

/** One check kind. id is the verifier program address. */
export interface VerifierInfo {
  id: Address
  /** Well-known: 'state', 'replay'. */
  name: string
  /** Verifier interface version. 1 today. */
  abi: number
  version: number
  label: string
  summary: string
  /** Who has to be trusted. Well-known: 'chain' (nobody, the chain evaluates), 'bonded' (bonded runners, open to challenge). Reserved: 'proof', 'enclave', 'key'. */
  strength: string
  /** Well-known: 'instant', 'window'. */
  finality: string
  /** True when nobody can change the program. While the core itself can be changed, it also takes a verifier that is held by the same key. */
  immutable: boolean
  /** How a visitor repeats the check. mode well-known: 'engine' (sandbox in the browser), 'chain' (read the account again), 'none'. */
  replay: { mode: string; engineId: Hex32 | null }
}

export interface PoolInfo {
  id: Address
  verifier: Address
  label: string
  bondMint: Ref<MintInfo>
  /** Bond locked per verdict, per challenge and per vote. */
  lockAmount: Amount
  challengeSecs: number
  voteSecs: number
  unbondDelaySecs: number
  /** Least total vote weight for a dispute to count. */
  quorumWeight: Amount
  maxFuel: U64
  engineId: Hex32
  runnerCount: number
  bondedTotal: Amount
  isDefault: boolean
}

export interface MintInfo {
  id: Address
  symbol: string
  name: string
  decimals: number
  /** Well-known: 'native', 'token', 'token-2022'. */
  program: string
  /** True for mints on the front end's own list. An unlisted mint still works. */
  listed: boolean
  /** Extension names found on a token-2022 mint. */
  extensions: string[]
  /** False when the core would refuse the mint. */
  accepted: boolean
  refusedBecause: string | null
  /** True when an authority can freeze accounts of this mint. */
  canFreeze: boolean
}

export interface TemplateInfo {
  /** For example 'table.sums'. */
  id: string
  version: number
  label: string
  summary: string
  /** The rule as a sentence with field keys in braces, for example "Rows add up to {total}". Only required fields are named in it. */
  rule: string
  /** One sentence each, shown next to every job that uses the template. */
  covers: string
  notCovered: string
  /** True: passing the check is the whole job. False: work that only fits the rule passes too, so the job should name its worker. */
  complete: boolean
  checkHash: Hex32
  checkLen: number
  verifier: Address
  fields: FieldSpec[]
  artifact: { description: string; accept: string; maxLen: number }
  fuelLimit: U64
  sourceUrl: string | null
  samples: TemplateSample[]
}

/**
 * A template carries two or more samples, in pairs: a failing sample directly follows the passing sample it differs from by one character.
 * Where the work fits on one line, the first pair has an artifactText without a line break, so it can be printed inline.
 */
export interface TemplateSample {
  label: string
  /** Form values for the template's fields. An optional field that is left empty is absent or an empty string; both mean the same. */
  values: Record<string, unknown>
  /** The work, as text. */
  artifactText: string
  /** 'pass' | 'fail' */
  expect: string
}

export interface JobTypeInfo {
  /** For example 'ledger.reconcile'. The list of version one is in section 9. */
  id: string
  version: number
  label: string
  summary: string
  verifier: Address
  /** Template this job type uses, or null when the poster brings a check ('custom') or the verifier needs none ('chain.condition'). */
  templateId: string | null
  /** How form values become check bytes. Well-known: 'json-canonical-v1', 'state-v1', 'raw'. Unknown: the adapter answers unknown_kind. */
  encoder: string
  fields: FieldSpec[]
  defaults: { deadlineSecs: number; verdictTimeoutSecs: number; fuelLimit: U64 | null }
}

/** One input of a form that is built from data. */
export interface FieldSpec {
  key: string
  label: string
  help: string
  /** Well-known: 'text', 'textarea', 'integer', 'decimal', 'address', 'hex', 'select', 'json', 'file'. Unknown: render a text input. */
  type: string
  required: boolean
  /** Characters for text fields. For type 'file': the largest size in bytes. Null: no limit of its own (for a file, the limit of the blob it becomes). */
  maxLen: number | null
  min: string | null
  max: string | null
  options: { value: string; label: string }[] | null
  example: string | null
  /**
   * The field counts only while the field named by key has one of these values. Otherwise it is not shown, not checked and left out of the values.
   * Left out or null: it always counts.
   */
  when?: { key: string; in: string[] } | null
}

export interface Stats {
  asOfSlot: Slot
  jobsOpen: number
  jobsPaid: number
  jobsReturned: number
  submissions: number
  passed: number
  runners: number
  /** Rewards locked in open jobs, per mint. */
  locked: Money[]
  /** Rewards paid so far, per mint. */
  paid: Money[]
  /** Runner bonds, per mint. */
  bonded: Money[]
}

/* ---------- jobs ---------- */

/** One source file the worker is given. Stored by hash, listed in the job's metadata. */
export interface JobInput { name: string; hash: Hex32; len: number; mime: string; /** First 600 characters when it is text, else null. Untrusted. */ preview: string | null; url: string | null }

export interface JobMeta {
  hash: Hex32
  /** 'ok' | 'missing' | 'mismatch'. Only 'ok' carries text. */
  status: string
  /** Untrusted. */
  title: string | null
  /** Untrusted. */
  description: string | null
  /** Untrusted. */
  tags: string[]
  /** What the worker is given. Empty when the metadata is not 'ok'. Names and previews are untrusted. */
  inputs: JobInput[]
}

/** A condition on one account, evaluated by the chain. */
export interface StateCheck {
  target: Address
  /** Required owner program of the target, or null for any. */
  owner: Address | null
  /** Well-known: 'data', 'lamports', 'closed'. */
  mode: string
  offset: number
  len: number
  /** Well-known: 'eq', 'ne', 'ge', 'le'. */
  op: string
  /** The value compared against, as hex of len bytes (little endian for ge and le). */
  value: string
}

export interface JobCheck {
  checkHash: Hex32
  /** Size of the check program in bytes, null for a state check. */
  checkLen: number | null
  template: Ref<TemplateInfo> | null
  paramsHash: Hex32
  paramsLen: number | null
  /** Parameters decoded as JSON when they are JSON and small, else null. Untrusted. */
  params: unknown | null
  /** The verifier's own bytes stored in the job, as hex. */
  data: string
  pool: Ref<PoolInfo> | null
  fuelLimit: U64 | null
  maxArtifactLen: number | null
  state: StateCheck | null
  /** TemplateInfo.rule with the job's values filled in, for example "Rows add up to 1840". For a job without a template: the sentence its encoder gives. Null when neither is known. Untrusted. */
  ruleText: string | null
}

export interface JobWinner { submission: Address; worker: Address; seq: number; paidAt: UnixTime; digest: Hex32; signature: Signature }

export interface Job {
  /** Address of the job account. */
  id: Address
  rulesVersion: number
  poster: Address
  nonce: U64
  /** Well-known: 'open', 'checking', 'draining', 'returnable', 'paid', 'returned'. */
  phase: string
  /** Well-known: 'open', 'paid', 'refunded', 'closed'. 'closed': the account is gone; what it ended as stays in `phase`. */
  chainState: string
  meta: JobMeta
  jobType: Ref<JobTypeInfo> | null
  verifier: Ref<VerifierInfo>
  check: JobCheck
  /** What the worker receives. */
  reward: Money
  /** Paid by the poster on top of the reward, taken only when a submission passes. */
  serviceCost: Money
  /** Lamports for the runner that produces the verdict. 0 for state checks. */
  verifyPay: Amount
  /** Lamports every submission puts down. */
  commitDeposit: Amount
  /** Lamports from lost deposits, paid with the reward or returned with it. */
  bonus: Amount
  createdAt: UnixTime
  deadline: UnixTime
  verdictTimeoutSecs: number
  commitCount: number
  /** Sequence number of the submission that is judged next. */
  headSeq: number
  /** Submissions that are committed or revealed and not resolved. */
  liveCount: number
  winner: JobWinner | null
  returnedAt: UnixTime | null
  /** Another job this one belongs to, for display only. */
  parent: Address | null
  /** Null: anyone may submit. Otherwise only this address may. Fixed when the job is posted. */
  onlyWorker: Address | null
  warnings: Warning[]
  signatures: { created: Signature; paid: Signature | null; returned: Signature | null; closed: Signature | null }
}

export interface BlobStatus { hash: Hex32; len: number | null; available: boolean; url: string | null }

/** A permissionless step that would succeed now. */
export interface DueStep {
  /** Well-known: 'skip_abandoned', 'judge', 'expire_verdict', 'force_expire', 'resolve_dispute', 'refund'. */
  kind: string
  target: Address
  text: string
}

export interface TimelineEntry {
  at: UnixTime
  slot: Slot
  /** An event type from ChainEvent.type. */
  what: string
  by: Address | null
  submission: Address | null
  note: string | null
  signature: Signature
}

export interface JobDetail {
  job: Job
  submissions: Submission[]
  timeline: TimelineEntry[]
  due: DueStep[]
  /** Why nothing is due, as one sentence, or null. */
  waitingFor: string | null
  blobs: { meta: BlobStatus; check: BlobStatus | null; params: BlobStatus | null }
}

export interface JobPage extends Page<Job> { /** Jobs per phase for the same query without its phases filter. Null when the source cannot count. */ counts: Record<string, number> | null }

export interface JobQuery {
  phases?: string[]
  jobTypes?: string[]
  verifiers?: Address[]
  mints?: Address[]
  poster?: Address
  /** Jobs this address may take. 'anyone': jobs without a named worker. An address: those, plus the jobs that name it. */
  openTo?: Address | 'anyone'
  /** Free text over title and tags. */
  q?: string
  /** Hide jobs with an unknown verifier, pool or mint. */
  knownOnly?: boolean
  /** 'newest' | 'deadline' | 'reward' */
  sort?: string
  cursor?: string
  limit?: number
}

/* ---------- submissions and verdicts ---------- */

export interface Verdict {
  /** 'pass' | 'fail' */
  status: string
  /** Numeric reason from the verifier. 0 for a pass. */
  reason: number
  /** Well-known: 'ok', 'check_failed', 'out_of_fuel', 'trap', 'bad_abi', 'check_rejected', 'artifact_missing', 'artifact_bad_length', 'condition_false'. */
  reasonId: string
  score: U64
  /** Fuel used by a replay check. 0 for a state check. */
  units: U64
  outputHash: Hex32
  /** Output of the check as UTF-8 when it is valid text, else null. Templates write one short sentence a person can read, for example "Rows add up to 1,840". Untrusted. */
  outputText: string | null
  /** The 32 bytes that stand for "this check on this input gave this verdict". Section 8. */
  digest: Hex32
}

export interface VerdictClaim {
  runner: Address
  verdict: Verdict
  at: UnixTime
  signature: Signature
}

export interface Attestation {
  id: Address
  submission: Address
  pool: Address
  round: number
  /** Well-known: 'proposed', 'challenged', 'final'. A proposal whose challenge window has ended reads 'final' at once. */
  state: string
  proposed: VerdictClaim
  challengeEndsAt: UnixTime
  challenge: VerdictClaim | null
  voteEndsAt: UnixTime | null
  votes: { proposed: Amount; challenge: Amount; neither: Amount; voters: number } | null
  /** Well-known: 'unchallenged', 'proposed_stands', 'challenge_wins'. Null until final. */
  outcome: string | null
}

export interface Submission {
  /** Address of the submission account. */
  id: Address
  job: Address
  seq: number
  worker: Address
  /** Well-known: 'committed', 'revealed', 'passed', 'failed', 'abandoned', 'unjudged', 'void'. */
  state: string
  /** True while this is the submission the job is waiting on: the job is open, seq equals Job.headSeq and state is 'committed' or 'revealed'. */
  isHead: boolean
  commitment: Hex32
  committedAt: UnixTime
  commitSlot: Slot
  revealBySlot: Slot
  /** What the worker put down at commit, in lamports. It does not count down as parts of it are paid out. */
  deposit: Amount
  artifact: BlobStatus | null
  seed: Hex32 | null
  revealedAt: UnixTime | null
  verdictBy: UnixTime | null
  /** Earliest time of the hard expiry. For the head of the queue it is exact: never less than 600 s after the submission became the head. */
  forceExpireAt: UnixTime | null
  /** The verdict the escrow acted on. Null until judged. */
  verdict: Verdict | null
  /** Progress of a replay verdict. Null for state checks, before the first proposal, and after a round that ended without a decision or with both claims voted wrong (the round is in the events). */
  attestation: Attestation | null
  settledAt: UnixTime | null
  /** What the worker received, when passed. */
  payout: Money | null
  signatures: { committed: Signature; revealed: Signature | null; settled: Signature | null; closed: Signature | null }
}

export interface SubmissionDetail { submission: Submission; job: Job; timeline: TimelineEntry[] }

/* ---------- workers, runners, account ---------- */

export interface Worker {
  address: Address
  firstSeenAt: UnixTime
  lastActiveAt: UnixTime
  submissions: number
  passed: number
  failed: number
  abandoned: number
  earned: Money[]
  jobTypes: string[]
}
export interface WorkerDetail { worker: Worker; recent: Submission[] }
export interface WorkerQuery { /** 'passed' | 'recent' */ sort?: string; cursor?: string; limit?: number }

export interface Runner {
  /** Address of the runner account. */
  id: Address
  authority: Address
  pool: Ref<PoolInfo>
  bonded: Amount
  locked: Amount
  unbonding: { amount: Amount; availableAt: UnixTime } | null
  verdicts: number
  challenges: number
  votes: number
  disputesWon: number
  disputesLost: number
  slashed: Amount
  lastActiveAt: UnixTime
}
export interface RunnerDetail { runner: Runner; recent: Attestation[] }
export interface RunnerQuery { pool?: Address; authority?: Address; cursor?: string; limit?: number }

export interface PendingReveal {
  /** Local id, kept in this browser. */
  id: string
  job: Address
  submission: Address
  seq: number
  artifactHash: Hex32
  artifactLen: number
  commitSlot: Slot
  revealBySlot: Slot
}

export interface Claimable {
  /** Well-known: 'reveal', 'advance', 'refund_job', 'close_job', 'close_submission', 'withdraw_bond', 'claim_vote_share'. */
  kind: string
  /** Name of the adapter action to call. */
  action: string
  target: Address
  amount: Money | null
  text: string
}

export interface AccountView {
  address: Address
  balances: Money[]
  posted: Job[]
  submissions: Submission[]
  pendingReveals: PendingReveal[]
  runners: Runner[]
  claimables: Claimable[]
}

/* ---------- events ---------- */

export interface ChainEvent {
  /** Cursor: grows with chain order. */
  id: string
  slot: Slot
  at: UnixTime
  signature: Signature
  /** Well-known: 'job.created', 'submission.committed', 'submission.revealed', 'submission.abandoned', 'verdict.proposed',
   *  'verdict.challenged', 'verdict.voted', 'verdict.resolved', 'submission.passed', 'submission.failed', 'submission.unjudged',
   *  'job.paid', 'job.returned', 'job.closed', 'submission.closed', 'runner.bonded', 'runner.unbonding', 'runner.withdrawn', 'pool.created'. */
  type: string
  job: Address | null
  submission: Address | null
  actor: Address | null
  data: Record<string, unknown>
}
export interface EventFilter { job?: Address; submission?: Address; address?: Address; types?: string[] }
export interface EventQuery extends EventFilter { cursor?: string; limit?: number }

/* ---------- costs ---------- */

export interface CostLine {
  /** Well-known: 'reward', 'service_cost', 'verify_pay', 'commit_deposit', 'bond', 'rent_deposit', 'network'. */
  id: string
  text: string
  amount: Money
  /** Well-known: 'no', 'on_close', 'unless_lost', 'if_unclaimed'. */
  returned: string
}
export interface FieldError { key: string; code: string; text: string }
export type Quote =
  | {
      ok: true; lines: CostLine[]; totals: Money[]; warnings: Warning[]
      /** From quotePostJob: the condition as the posted job will state it, the same text as JobCheck.ruleText. Left out by the other quotes. */
      ruleText?: string | null
    }
  | { ok: false; error: ActionError; fieldErrors: FieldError[] }

/* ---------- replay ---------- */

export interface CheckRunInput {
  /**
   * A registry template, a check program the caller brings, or the check of an existing job.
   * { jobId }: the adapter fetches the job's check and parameters by hash, as replaySubmission does, and uses the job's fuel limit;
   * params and fuelLimit are left out then. For a job with a state check nothing is run: the outcome is the job's condition
   * evaluated on the account as it is now, and artifact is ignored.
   */
  check: { templateId: string } | { bytes: Uint8Array } | { jobId: Address }
  /** Form values in the convention of JobDraft.values, or raw parameter bytes. Left out: no parameters, or with { jobId } the job's own. */
  params?: { values: Record<string, unknown> } | { bytes: Uint8Array }
  artifact: Uint8Array
  /** 32 bytes as hex. Defaults to 64 zeros. The real seed of a submission is not known before its reveal. */
  seed?: Hex32
  /** Left out: the template's limit, the job's limit, or ProtocolInfo.defaults.fuelLimit for { bytes }. */
  fuelLimit?: U64
}

export interface ReplayProgress {
  /** Well-known: 'fetching', 'hashing', 'loading_engine', 'running', 'reading_chain', 'comparing'. */
  phase: string
  /** 'check' | 'params' | 'artifact' | 'engine' */
  which: string | null
  loaded: number | null
  total: number | null
  unitsUsed: U64 | null
}

export interface ReplayError {
  /** 'blob_missing' | 'hash_mismatch' | 'too_large' | 'unknown_kind' | 'engine_unavailable' | 'engine_failure' | 'not_revealed' | 'rpc_unavailable' | 'api_unavailable' | 'aborted' */
  code: string
  which: string | null
  text: string
}

export interface ReplayComparison {
  /** Digest of the verdict the chain holds: the final one, else the proposed one. Null when there is none yet. */
  onChainDigest: Hex32 | null
  /** 'final' | 'proposed' | 'none' */
  onChainSource: string
  matches: boolean | null
}

export type ReplayOutcome =
  | { ok: true; verdict: Verdict; checkHash: Hex32; inputHash: Hex32; engineId: Hex32 | null; elapsedMs: number; comparison: ReplayComparison | null }
  | { ok: false; error: ReplayError }

export interface ReplayOptions { onProgress?: (p: ReplayProgress) => void; signal?: AbortSignal }

/* ---------- actions ---------- */

/** What a button shows while an action runs. Before the call the button is idle. */
export interface ActionProgress {
  /** Well-known: 'needs_wallet', 'preparing', 'uploading', 'awaiting_signature', 'sending', 'confirming', 'waiting', 'confirmed', 'failed'. */
  phase: string
  /** 1 based index of the current step and the number of steps. */
  step: number
  steps: number
  /** Well-known: 'upload_blobs', 'create_job', 'commit', 'upload_artifact', 'reveal', 'judge', 'crank', 'bond', 'verdict', 'vote', 'close'. */
  stepId: string
  signature: Signature | null
}

export interface ActionError {
  /** Section 6.2. */
  code: string
  /** Name of the program error when code is 'program_error'. Section 6.3. */
  program: string | null
  text: string
  /** True when calling the action again can work. */
  retryable: boolean
}

export type ActionResult<T> =
  | { ok: true; value: T; signatures: Signature[] }
  | { ok: false; error: ActionError; signatures: Signature[] }

export interface ActionOptions { onProgress?: (p: ActionProgress) => void; signal?: AbortSignal }

export interface JobDraft {
  jobTypeId: string
  title: string
  description: string
  tags: string[]
  /** Source files for the worker. */
  inputs: { name: string; mime: string; bytes: Uint8Array }[]
  /**
   * Form values keyed by FieldSpec.key. Every field holds the text as typed: integers and amounts as decimal text,
   * 'json' as text that parses, 'select' the option's value. An empty optional field is '' or absent, and so is a field whose `when` does not hold. A 'file' field holds a Uint8Array.
   */
  values: Record<string, unknown>
  /** Only for job types without a template: the poster's own check program. */
  checkBytes: Uint8Array | null
  rewardMint: Address
  rewardAmount: Amount
  /** Null: 0 for a job with a state check, else ProtocolInfo.defaults.verifyPay. */
  verifyPay: Amount | null
  /** Null, here and for poolId: ProtocolInfo.defaults. */
  commitDeposit: Amount | null
  poolId: Address | null
  /** Null: what the template's own rule gives where it has one ('code.match-reference'), else the job type's default. Above the pool's maxFuel: a field error. */
  fuelLimit: U64 | null
  deadline: UnixTime
  /** Null: the job type's default, and for a replay check at least the pool's challengeSecs + voteSecs + 1,800. */
  verdictTimeoutSecs: number | null
  parent: Address | null
  /** Null: open to anyone. */
  onlyWorker: Address | null
}

/** One instruction of the chain, as the caller built it. */
export interface Instruction { programId: Address; accounts: { address: Address; signer: boolean; writable: boolean }[]; data: Uint8Array }
export interface SubmitInput {
  jobId: Address
  /** Empty for a state check. */
  artifact: Uint8Array
  /** State checks only: the action that makes the condition true. It is sent in the same transaction as the reveal and the verdict. */
  actionInstructions?: Instruction[]
}
export interface BondInput { poolId: Address; amount: Amount }
export interface VerdictInput {
  submissionId: Address
  /** The outcome of replaySubmission, passed back unchanged. */
  verdict: Verdict
}
export interface VoteInput { submissionId: Address; /** 'proposed' | 'challenge' | 'neither' */ side: string }

/** Everything the screens read and call. S is the shell's wallet session. */
export interface Adapter<S> {
  /** true: the data is made up and every screen says so. */
  sample: boolean

  /* reads, no wallet */
  getHealth(): Promise<Health>
  getProtocol(): Promise<ProtocolInfo>
  getRegistry(): Promise<Registry>
  getStats(): Promise<Stats>
  listJobs(query?: JobQuery): Promise<JobPage>
  getJob(id: Address): Promise<JobDetail | null>
  getSubmission(id: Address): Promise<SubmissionDetail | null>
  listWorkers(query?: WorkerQuery): Promise<Page<Worker>>
  getWorker(address: Address): Promise<WorkerDetail | null>
  listPools(): Promise<PoolInfo[]>
  listRunners(query?: RunnerQuery): Promise<Page<Runner>>
  getRunner(id: Address): Promise<RunnerDetail | null>
  /** Submissions whose attestation is 'challenged', oldest vote deadline first. */
  listDisputes(query?: { pool?: Address; cursor?: string; limit?: number }): Promise<Page<SubmissionDetail>>
  getAccount(address: Address): Promise<AccountView>
  listEvents(query?: EventQuery): Promise<Page<ChainEvent>>
  /** Calls onEvent for every new event that matches. Returns the unsubscribe function. */
  subscribe(filter: EventFilter, onEvent: (e: ChainEvent) => void): () => void

  /* costs for the confirm step, no wallet */
  quotePostJob(draft: JobDraft): Promise<Quote>
  quoteSubmit(jobId: Address): Promise<Quote>
  quoteBond(input: BondInput): Promise<Quote>

  /* replay, no wallet */
  replaySubmission(id: Address, opts?: ReplayOptions): Promise<ReplayOutcome>
  runCheck(input: CheckRunInput, opts?: ReplayOptions): Promise<ReplayOutcome>

  /* actions */
  postJob(s: S, draft: JobDraft, opts?: ActionOptions): Promise<ActionResult<{ jobId: Address }>>
  submitWork(s: S, input: SubmitInput, opts?: ActionOptions): Promise<ActionResult<{ submissionId: Address; seq: number }>>
  resumeReveal(s: S, pendingId: string, opts?: ActionOptions): Promise<ActionResult<{ submissionId: Address }>>
  advanceJob(s: S, jobId: Address, opts?: ActionOptions): Promise<ActionResult<{ done: DueStep[] }>>
  refundJob(s: S, jobId: Address, opts?: ActionOptions): Promise<ActionResult<{ returned: Money[] }>>
  closeJob(s: S, jobId: Address, opts?: ActionOptions): Promise<ActionResult<{ returned: Money[] }>>
  closeSubmission(s: S, submissionId: Address, opts?: ActionOptions): Promise<ActionResult<{ returned: Money[] }>>
  bondRunner(s: S, input: BondInput, opts?: ActionOptions): Promise<ActionResult<{ runnerId: Address }>>
  requestUnbond(s: S, input: BondInput, opts?: ActionOptions): Promise<ActionResult<{ availableAt: UnixTime }>>
  withdrawBond(s: S, poolId: Address, opts?: ActionOptions): Promise<ActionResult<{ returned: Money[] }>>
  postVerdict(s: S, input: VerdictInput, opts?: ActionOptions): Promise<ActionResult<{ attestationId: Address }>>
  challengeVerdict(s: S, input: VerdictInput, opts?: ActionOptions): Promise<ActionResult<{ attestationId: Address }>>
  voteOnDispute(s: S, input: VoteInput, opts?: ActionOptions): Promise<ActionResult<{ attestationId: Address }>>
  /** outcome, well-known: 'proposed_stands', 'challenge_wins', 'both_wrong', 'undecided'. After the last two the round is over and Submission.attestation is null until a new proposal. */
  resolveDispute(s: S, submissionId: Address, opts?: ActionOptions): Promise<ActionResult<{ outcome: string }>>
  /** Settles every unsettled vote of the caller on this submission: frees the lock, and pays the share when the vote was right. */
  claimVoteShare(s: S, submissionId: Address, opts?: ActionOptions): Promise<ActionResult<{ returned: Money[] }>>
}
