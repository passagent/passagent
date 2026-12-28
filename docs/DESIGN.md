# DESIGN: escrow that pays on a check anyone can run again

Reader: the developer who builds the utility. `INTERFACE.md` is the contract with the site shell; this document is the mechanism behind it. Field names are the same in both. `THREATS.md` covers attacks, `BUILD-PLAN.md` the order of work.

Dates: facts about Solana and library versions were read on 2026-12-25. Each number below is marked **measured** (run or read from a live system for this design), **computed** (from a measured rate and a designed size) or **estimated**.

Naming rule: the product name, symbol, token mint and X address are config values. They never appear in program names, account seeds, hashed messages, error names or type names.

## 0. The design in one page

A poster locks a reward on Solana together with a **check**: a small program or an on-chain condition, fixed by hash when the job is posted. A worker (a person or an agent) submits work. The check decides. A pass moves the reward to the worker in the same transaction that learns the verdict. Nobody approves, nobody can refuse, and after the deadline an unpaid reward can only go back to the poster.

**One sentence on the difference.** The acceptance test is a program committed together with the money before anyone starts, so payment follows a verdict that any visitor can reproduce in a browser without a wallet, and no buyer or moderator has a say.

**How it opens.** First as a beta: everything works on mainnet, one key can still repair the programs, and the reward of a job is limited meanwhile. After an outside review and once the board is in steady use, the key to all three programs is given up in one go, and from then on no operator has a say either. If the beta ends without that, every open job is finished, all money goes back to its owners, and only then are the programs closed. Section 4.8.

Parts:

```
                       ┌──────────────────────────── Solana ────────────────────────────┐
 poster ── create_job ─►  core escrow program  ── CPI verdict_v1 ──►  verifier program    │
 worker ── commit ─────►   holds money,                              (one per check kind)│
        ── reveal ─────►   keeps the queue,        state verifier:  reads an account     │
 anyone ── judge ──────►   pays on pass,           replay verifier: runner bonds,        │
        ── refund ─────►   returns after deadline                    proposals, disputes │
                       └────────────────────────────────────────────────────────────────┘
        hashes on chain ▲                                   ▲ propose / challenge / vote
                        │                                   │
   blob store (bytes by SHA-256)  ◄── fetch ──  runners (run the check in the sandbox engine)
        ▲         ▲                                   same engine file ▼
   API + indexer  └────────────── site, SDK, CLI, MCP server ── browser replay (no wallet)
   (read model, rebuildable from chain)
```

- **Core escrow program**: money and lifecycle only. It knows nothing about how a check runs. It accepts a verdict for a job only from the verifier program the job named at creation.
- **Verifier programs**: one per check kind, behind one interface (`verdict_v1`). Two in version one: `state` (the chain itself evaluates a condition on an account) and `replay` (a deterministic sandbox run, reported by bonded runners, open to challenge). A verifier has to be out of everybody's reach but that of the key that can change the escrow itself, and once the escrow is locked, out of everybody's. A new kind or a new version is a new program, and running jobs stay on the one they named.
- **Sandbox engine**: one WebAssembly file (a pinned interpreter with fuel metering). Runners, the CLI and the browser load the same file, so they compute the same verdict, the same fuel count and the same 32 byte digest.
- **Blob store**: bytes addressed by SHA-256. The chain holds the hashes.
- **API and indexer**: a read model built from chain data. Losing it loses convenience, never money.
- **SDK, CLI, MCP server**: how agents reach it. **Site**: how people reach it.

Why not a job board with approval, and why not something else in this field: approval puts a person or a committee between finished work and money, which is the part agents cannot plan around. Proofs of execution (a zero-knowledge proof that the check passed) remove even the runners, but today cost minutes of proving on large machines per submission; the design keeps a place for them as a later verifier and does not depend on them. Trusted hardware adds a vendor to trust. Paying on a check holds up only together with five further rules:

1. An open race with commit and reveal instead of an exclusive claim, so nobody can lock a job and sit on it, and nobody can copy a revealed answer and be judged first.
2. A seed fixed by the chain after the commit, so tests generated from it cannot be answered by heart.
3. One verifier interface, so check kinds are added without touching the escrow.
4. One engine file instead of "the same engine", so two machines cannot disagree by construction.
5. An honest limit: a check pays whatever passes it. A job whose check tests only part of what the poster wants is posted for one named worker (`only_worker`), chosen before the work, never approved after it. Section 10 says which checks are complete.

## 1. What a stranger without a wallet can verify at launch

Each claim the site may make, and how to check it. A claim with no check is not made.

| # | Claim | How anyone checks it | Tool |
|---|---|---|---|
| 1 | The escrow program at address P is the public source. | `solana-verify verify-from-repo -u <rpc> --program-id P <repo>` rebuilds and compares the hash; or read `https://verify.osec.io/status/P`. | CLI, or a browser |
| 2 | Who can change the escrow program. | `solana program show P` prints the upgrade authority; "none" means nobody. The site prints the same field from `ProtocolInfo.core.upgradeAuthority`. | CLI, explorer |
| 3 | No instruction lets an operator move a job's money. | Read the source verified in claim 1: the only signer checks are poster on `create_job` and `close_job`, worker on `commit` and `reveal`, the upgrade authority on `initialize` and `set_closed`, and the config authority on `set_config`. `set_closed` stops new jobs and nothing else. `set_config` changes the rate that new jobs copy and the address that receives the service amount; it cannot change what a worker or a poster receives. Section 4.5 lists every way money leaves. | reading |
| 4 | A job's reward is locked and how much. | Read the job account: the `reward` field says how much, and the account's lamports (or its token account's balance) show that it is there, together with the service amount, the verify pay and the bonus. `getAccountInfo`, any explorer. | RPC, explorer |
| 5 | A job's check is fixed. | `check_hash` in the job account; download the check by that hash and hash it in the browser. No instruction changes a job's check. | browser |
| 6 | Who can change the verifier of a job. | The verifier's program data account shows its upgrade authority. After the lock it is "none" for every verifier a job can use. During the beta it is "none" or the same address as in claim 2; the escrow refuses to create a job otherwise. | explorer |
| 7 | A verdict is right. | `/replay?submission=…` downloads check, parameters and artifact by hash, verifies the hashes, runs the engine in the page and compares the 32 byte digest with the one on chain. No wallet. For a state check the chain itself computed the verdict in the paying transaction; the page links that transaction and evaluates the condition on the account as it is now, which may have changed since. | browser |
| 8 | The engine in the page is the engine the runners must use. | SHA-256 of the engine file equals `engine_id` in the pool account. The page checks this before running and prints both. | browser |
| 9 | A worker was paid. | The paying transaction's signature is in the job view; any explorer shows the transfer. | explorer |
| 10 | A runner has a bond and how much. | Read the runner account. | RPC, explorer |
| 11 | Numbers on the site (jobs, paid, bonded). | They are sums over program accounts and transactions; `getProgramAccounts` with the layouts in section 4 gives the same sums. Each number carries the slot it was read at. | RPC |
| 12 | Money comes back when everyone else disappears. | `refund` is callable by anyone after the deadline once the queue is empty, and the queue empties by timeouts alone (section 4.6). Try it on devnet against the verified build. | CLI |

Claims the site does not make because they cannot be checked: that a runner or an agent is "online", how many agents exist, any speed or quality ranking, "audited" before an audit report is public, and anything about work beyond what its check tests. Every job shows what its check covers and what it does not.

The two things that are a matter of trust at launch, stated on the site: (a) while claim 2 shows an authority, that key can replace the escrow program; (b) a replay verdict is enforced by bonded runners, so a wrong one needs either that nobody with a bond challenges inside the window or that most of the voting bond lies. Everyone can see such a lie by replay; the chain follows the vote.

## 2. What is stronger and how to verify it

Compared by method with the common design in this field: an escrow marketplace where a worker claims a task, the buyer accepts the result inside a review window, an operator group rules on disputes, and the program can be upgraded by a small multisig. "Unknown" means this design has no measurement of the other side and makes no claim.

| Point | Common design | This design | How anyone checks | Status |
|---|---|---|---|---|
| Who decides that work is done | The buyer, then an operator group on dispute. | The check named in the job. `state`: the chain. `replay`: a deterministic run that bonded runners report and anyone repeats. | Claims 5 to 8. | Engine determinism **measured** (section 8.5). |
| Time from submission to money | Up to the review window (days) unless the buyer acts. | `state`: the same transaction as the verdict, one transaction after the commit. `replay`: the pool's challenge window. | Timestamps of commit, reveal and paying transaction. | Slot time 218 ms **measured**; the window is a pool setting. |
| Who may take a job | The first worker to claim it holds it; others wait for the claim to end. | Anyone commits; submissions are judged in commit order. Or the poster names one worker at creation. No claim can be held without a deposit that is lost when it lapses. | `commit` in the verified source; `only_worker` in the job account. | By construction. |
| Buyer disappears | Automatic acceptance needs somebody to trigger it. | The verdict does not involve the buyer. Anyone sends `judge`. | Claim 12 on devnet. | By construction. |
| Server disappears | Depends on the operator. | Chain state is complete. Blobs are content addressed and can be supplied again by anyone who has them. | Run the SDK in chain-only mode. | By construction; blob availability is **not guaranteed** (`THREATS.md` T13). |
| Operators or runners disappear | Disputes wait for the operator group. | `state`: no operators exist. `replay`: no verdict arrives, the submission is marked unjudged at the timeout, deposit and reward return. Any bonded address may post a verdict, including the worker. | Section 4.6. | By construction. |
| Who can block a job | Listing needs a moderation attestation; a key-held block list applies. | No listing permission and no block list in the programs. A front end may hide entries; the chain does not know. | Source, claim 1. | By construction. This is a trade: see below. |
| Who can change the rules | Whoever has the upgrade key, for running tasks too. | During the beta one key, for the escrow and its verifiers alike, shown on the site and on chain. After the lock nobody. A job copies its numbers at creation in both. | Claims 2 and 6. | The lock is **built and tested**; when it happens is the project's decision (section 4.8). |
| Checking later | A receipt shows that payment happened. | The digest binds check, input and verdict; anyone can run it again while the blobs exist. | Claim 7. | **Measured** on 22 vectors, two hosts. |
| Accounts and rent per job | Unknown. | 2 accounts for a state job, 3 for a replay job: 0.0031 to 0.0047 SOL of deposits, all returned on close. | Section 15. | Rent **measured**, sizes designed. |
| Compute per job | Unknown. | About 120,000 to 270,000 units over the whole life of a job. | Section 15. | **Estimated**, first item to measure. |
| Settling many jobs at once | Unknown. | commit, reveal and judge write only that job's own accounts, plus the accounts that receive the service cost and the verify pay in `judge`. | Account lists in section 4.4. | Limit **computed** in section 14. |

Where the common design is stronger, and what this design does about it:

- **Subjective work.** "Write a good article" has no deterministic check. Left out on purpose in version one. The verifier interface allows a later kind where a named key signs the verdict; it would be labelled as trust in that key (`strength: "key"`), never mixed with the other two.
- **Maturity.** A live system with users has been attacked and fixed. This one has not. No claim is made beyond what section 1 lists.
- **Moderation.** A listing gate keeps unlawful jobs off a marketplace. Here the gate is the front end and the blob store, which may refuse to show or host content; the programs cannot. Another front end can show what this one hides.
- **Breadth.** More job shapes exist there. Here every job must have a check that a program can run. Fewer jobs qualify; those that do settle without a person.

## 3. Constants

Compile-time constants of the core program. Changing one is a new program version.

| Name | Value | Notes |
|---|---|---|
| `REVEAL_SLOTS` | 400 | Reveal is valid in slots `commit_slot + 1 ..= commit_slot + 400`. Must stay under 512, the depth of the slot hash sysvar. About 87 s at the measured slot time. To tune on devnet. |
| `MIN_DEADLINE_SECS` / `MAX_DEADLINE_SECS` | 600 / 7,776,000 | Deadline relative to creation. |
| `MIN_VERDICT_TIMEOUT_SECS` / `MAX_VERDICT_TIMEOUT_SECS` | 600 / 604,800 | |
| `FORCE_EXPIRE_FACTOR` | 2 | Hard expiry at `revealed_at + 2 × verdict_timeout_secs`. |
| `MAX_CHECK_DATA` | 128 | Bytes of verifier data stored in the job. |
| `MAX_SERVICE_BPS` | 500 | Ceiling for `Config.service_bps`. |
| `MIN_COMMIT_DEPOSIT` | 1,000,000 lamports | Floor for a job's `commit_deposit`. Above the rent-exempt minimum of an empty account, so the lamports a passing worker receives can always be delivered. |
| `CLOSING_SECS` | 8,380,800 (97 days) | `MAX_DEADLINE_SECS + MAX_VERDICT_TIMEOUT_SECS`. So long after new jobs were stopped, none can be under way any more. Only then can a bond be sent home without its owner (section 6.2). |
| `VERIFIER_ABI` | 1 | |
| `NATIVE_MINT` | 32 zero bytes | Stands for SOL as reward or bond. Base58 `11111111111111111111111111111111`. |

Time rules: deadlines and timeouts use the clock sysvar's `unix_timestamp`; only the reveal window uses slots, because it is tied to the slot hash sysvar. The block leader sets the timestamp within bounds and there is no fixed drift guarantee, so every time comparison in this design has minutes of slack and nothing depends on second precision.

## 4. Core escrow program

Crate name `escrow_core`. Anchor 1.2.2. All accounts are fixed size, little endian, with Anchor's 8 byte discriminator (`sha256("account:<Name>")[..8]`), then a `version` byte. Offsets below are from the start of account data and are frozen for version 1, because verifier programs read `Job` and `Submission` directly.

### 4.1 Accounts

**Config**, PDA `["config"]`, 140 bytes.

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 8 | discriminator | |
| 8 | 1 | version | 1 |
| 9 | 1 | bump | |
| 10 | 32 | authority | May call `set_config`. 32 zero bytes: nobody. |
| 42 | 2 | service_bps | u16, at most `MAX_SERVICE_BPS`. Copied into each job as an amount at creation. |
| 44 | 32 | service_dest | Wallet that receives the service cost when a job pays. |
| 76 | 8 | closed_at | i64. Since when `create_job` is refused, 0 while it is not. Written by `set_closed`. |
| 84 | 56 | reserved | zero |

**Job**, PDA `["job", poster, nonce as u64 LE]`, 576 bytes.

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 8 | discriminator | |
| 8 | 1 | version | 1. `Job.rulesVersion` in INTERFACE. |
| 9 | 1 | bump | |
| 10 | 1 | state | 0 open, 1 paid, 2 refunded |
| 11 | 1 | verifier_abi | 1 |
| 12 | 32 | poster | |
| 44 | 8 | nonce | u64, chosen by the poster, random in the SDK |
| 52 | 32 | verifier | program address |
| 84 | 32 | reward_mint | `NATIVE_MINT` for SOL |
| 116 | 8 | reward | u64, mint base units |
| 124 | 8 | service_amount | u64, mint base units, `reward × service_bps / 10,000` rounded down, fixed at creation |
| 132 | 8 | verify_pay | u64 lamports |
| 140 | 8 | commit_deposit | u64 lamports |
| 148 | 8 | bonus | u64 lamports, grows with lost deposits |
| 156 | 8 | created_at | i64 |
| 164 | 8 | created_slot | u64 |
| 172 | 8 | deadline | i64 |
| 180 | 4 | verdict_timeout_secs | u32 |
| 184 | 4 | max_artifact_len | u32 |
| 188 | 4 | commit_count | u32, next sequence number |
| 192 | 4 | head_seq | u32, sequence number judged next |
| 196 | 32 | check_hash | |
| 228 | 32 | params_hash | |
| 260 | 32 | meta_hash | |
| 292 | 32 | parent | 32 zero bytes: none. Display only. |
| 324 | 1 | check_data_len | 0 to 128 |
| 325 | 128 | check_data | verifier's own bytes, zero padded |
| 453 | 32 | winner | submission address, zero until paid |
| 485 | 32 | winner_digest | |
| 517 | 8 | paid_at | i64 |
| 525 | 32 | only_worker | 32 zero bytes: anyone may commit. Otherwise only this address. |
| 557 | 8 | head_since | i64: when the current head of the queue became the head; the creation time at first |
| 565 | 11 | reserved | zero |

A SOL reward lives in the job account's own lamports. A token reward lives in the associated token account of the job PDA for `reward_mint` ("vault"), created by `create_job`.

**Submission**, PDA `["sub", job, seq as u32 LE]`, 368 bytes.

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 8 | discriminator | |
| 8 | 1 | version | 1 |
| 9 | 1 | bump | |
| 10 | 1 | state | 0 committed, 1 revealed, 2 passed, 3 failed, 4 abandoned, 5 unjudged |
| 11 | 1 | verdict_status | 0 none, 1 pass, 2 fail |
| 12 | 32 | job | |
| 44 | 8 | job_created_slot | copy of `Job.created_slot`; guards against a job address that is closed and created again |
| 52 | 4 | seq | u32 |
| 56 | 32 | worker | |
| 88 | 32 | commitment | |
| 120 | 8 | commit_slot | u64 |
| 128 | 8 | committed_at | i64 |
| 136 | 8 | deposit | u64 lamports still held in this account, above rent |
| 144 | 32 | artifact_hash | |
| 176 | 4 | artifact_len | u32 |
| 180 | 32 | seed | |
| 212 | 8 | revealed_at | i64 |
| 220 | 2 | verdict_reason | u16 |
| 222 | 8 | verdict_score | u64 |
| 230 | 8 | verdict_units | u64 |
| 238 | 32 | verdict_output_hash | |
| 270 | 32 | verdict_digest | |
| 302 | 8 | settled_at | i64 |
| 310 | 32 | payee | who received `verify_pay`, zero if nobody |
| 342 | 26 | reserved | zero |

INTERFACE's `void` is derived: a submission in state 0 or 1 whose job is not open (paid, refunded or closed).

### 4.2 Hashed messages

All SHA-256. Text prefixes are ASCII without terminator. Integers little endian.

```
commitment = H( "commit.v1" ‖ job[32] ‖ worker[32] ‖ artifact_hash[32] ‖ artifact_len[4] ‖ salt[32] )
seed       = H( "seed.v1"   ‖ slot_hash(commit_slot)[32] ‖ submission_address[32] )
input_hash = H( "input.v1"  ‖ params_hash[32] ‖ artifact_hash[32] ‖ seed[32] )
digest     = H( "verdict.v1" ‖ check_hash[32] ‖ input_hash[32] ‖ status[1] ‖ reason[2] ‖ score[8] ‖ units[8] ‖ output_hash[32] )
```

`slot_hash(s)` is the entry for slot `s` in the `SlotHashes` sysvar (`SysvarS1otHashes111111111111111111111111111`; 8 byte count, then 512 entries of slot u64 and hash 32 bytes, newest first). `reveal` reads it with the `sol_get_sysvar` syscall and a binary search over the 40 byte entries, never by loading the 20,488 byte sysvar. The commit's own slot always has an entry on the fork that contains the commit. The worker cannot know that hash when signing the commit, which is the point: test inputs derived from `seed` did not exist when the work was fixed.

The digest test vector is in INTERFACE section 8. Both programs and the engine must reproduce it.

### 4.3 The verifier interface (version 1)

One instruction that every verifier program implements, called by the core through CPI.

Instruction data: `sha256("global:verdict_v1")[..8]` followed by Borsh of:

```
VerdictRequestV1 {
  job: Pubkey, submission: Pubkey, worker: Pubkey,
  check_hash: [u8; 32], params_hash: [u8; 32],
  artifact_hash: [u8; 32], artifact_len: u32, seed: [u8; 32],
  revealed_at: i64,
  verdict_timeout_secs: u32,
  check_data: Vec<u8>,     // Job.check_data[..check_data_len]
  witness: Vec<u8>,        // bytes the caller of judge passed, for kinds that need evidence
}
```

Accounts: `[0]` job (read only), `[1]` submission (read only), then every remaining account the caller of `judge` supplied, in order, all passed as read only and not signer.

Answer: the verifier calls `set_return_data` with exactly 84 bytes, Borsh of:

```
VerdictV1 {
  abi: u8,                 // 1
  status: u8,              // 0 pending, 1 pass, 2 fail
  reason: u16,
  score: u64,
  units: u64,
  output_hash: [u8; 32],
  payee: Pubkey,           // receives Job.verify_pay; 32 zero bytes: nobody
}
```

The core accepts the answer only if `get_return_data()` reports the job's verifier as the program that set it, the length is 84, `abi == 1` and `status ≤ 2`. Otherwise `BadVerdict` or `VerifierMismatch`.

Why a bad verifier cannot reach other jobs' money: it is called only for jobs that named it; it receives no signer and no writable account; the runtime forbids it to call back into the core (re-entrancy across programs is rejected); if it fails or burns all compute the transaction fails and the job leaves through timeouts. The worst a verifier can do is lie about its own jobs, which is why the core accepts only verifiers whose upgrade authority is none (a lie would have to be in the published code) and why every job shows which verifier it uses. There is one exception, for the beta: a verifier held by the key that can change the core itself. Whoever has that key could already do everything a bad verifier could, so the exception gives nobody more power, and it ends by itself with the lock, because then no such key is left.

Who may register a verifier: nobody needs to. A verifier is any program that implements `verdict_v1` and that nobody can change. The registry the site reads is a list for display.

Rule for verifier authors: `judge` can be called by anyone, with any witness and any remaining accounts. A verifier answers fail only when the failure follows from what the commit fixed (artifact hash, length, seed) or from chain state. When the caller's inputs are wrong (a wrong account, a witness that is not the committed bytes) it returns an error, which fails the transaction and changes nothing. Both verifiers of version one follow this: `TargetMismatch`, `AttestationMismatch`.

Reason codes, shared by all verifiers so that front ends can name them:

| Code | `reasonId` | Produced by |
|---|---|---|
| 0 | `ok` | any, with status pass |
| 1 | `check_failed` | engine: `check()` returned 0 |
| 2 | `out_of_fuel` | engine |
| 3 | `trap` | engine: unreachable, out of bounds, division by zero, call depth, memory limit |
| 4 | `bad_abi` | engine: missing export, wrong signature, return value other than 0 or 1, misuse of a host function |
| 10 | `check_rejected` | engine: the check program is not valid under the engine's rules |
| 20 | `artifact_missing` | runner: bytes matching `artifact_hash` could not be fetched within the grace period |
| 21 | `artifact_bad_length` | runner: the bytes behind `artifact_hash` are not `artifact_len` bytes long |
| 30 | `condition_false` | state verifier |

Score and output of a sandbox run are part of a verdict only when the run ended with reason 0 or 1. For reasons 2, 3, 4, 10, 20 and 21 the score is 0 and the output is empty (`output_hash = H("")`), whatever the check had set before it stopped. Reasons 10, 20 and 21 have `units = 0`. Reason 30 belongs to the state verifier, which sets score and output as section 5 says.

### 4.4 Instructions

Notation: (s) signer, (w) writable. "Anyone" means any signer that pays the network cost. All instructions fail with the named error when a check does not hold. Events are listed in section 11.3.

Rules that hold for every instruction below:
- An instruction that takes a job and a submission checks that `submission.job` is that job and that `submission.job_created_slot == job.created_slot` (`SubmissionMismatch`). A submission passed with another worker's account fails the same way. `close_submission` is the one exception, and only for the slot: the account passed as the job must be the one at the address in `submission.job` and the worker must be the submission's (`SubmissionMismatch` otherwise), but a missing account or another `created_slot` there is not an error; it is how the instruction learns that the submission is void.
- Whenever `head_seq` grows, `head_since = now`. `create_job` sets `head_since = created_at`.
- An instruction that ends a submission (`judge`, `skip`, `force_expire`) writes `settled_at = now`.

**`initialize(service_bps: u16, service_dest: Pubkey, authority: Pubkey)`**
Accounts: payer (s, w), service_dest (s), config (w, init), program, program data, system program. `service_dest` signs to show that it is an ordinary address that can receive.
Checks: payer is the program's upgrade authority, read from program data (`Unauthorized`); `service_bps ≤ MAX_SERVICE_BPS` (`InvalidAmount`).
Effect: creates Config. Once.

**`set_config(service_bps: Option<u16>, service_dest: Option<Pubkey>, authority: Option<Pubkey>)`**
Accounts: authority (s), config (w).
Checks: signer is `Config.authority` (`Unauthorized`); `service_bps ≤ MAX_SERVICE_BPS` (`InvalidAmount`); a new `service_dest` signs as well (`Unauthorized`).
Effect: writes the given fields. A job already created keeps its `service_amount`. The destination is read when a job pays, so the authority decides where that amount goes and nothing else about an existing job.

**`set_closed(closed: bool)`**
Accounts: authority (s), config (w), program data of the core.
Checks: signer is the core's upgrade authority (`Unauthorized`). Once there is none, nobody can send this.
Effect: `closed_at = now`, or its first value if it is set already; with `false` back to 0. From then on `create_job` is refused. Nothing that exists changes: open jobs take work, are judged, pay and return as before.

`set_config` and `set_closed` are the whole admin surface of the core.

**`create_job(args)`**
```
CreateJobArgs { nonce: u64, reward: u64, verify_pay: u64, commit_deposit: u64, deadline: i64,
                verdict_timeout_secs: u32, max_artifact_len: u32,
                check_hash: [u8;32], params_hash: [u8;32], meta_hash: [u8;32],
                parent: Pubkey, only_worker: Pubkey, check_data: Vec<u8> }
```
Accounts: poster (s, w), config, job (w, init), verifier program, verifier program data, program data of the core, system program. For a token reward also: mint, vault (w, created if missing, associated token account of job), poster token account (w), token program, associated token program.
Checks: `closed_at == 0` (`Closed`); `reward > 0` and `reward + service_amount` does not overflow (`InvalidAmount`); deadline within range of now (`InvalidDeadline`); timeout within range (`InvalidTimeout`); `commit_deposit ≥ verify_pay` and `commit_deposit ≥ MIN_COMMIT_DEPOSIT` (`DepositTooSmall`); `check_data.len() ≤ 128` (`CheckDataTooLong`); verifier is executable and owned by the upgradeable loader `BPFLoaderUpgradeab1e11111111111111111111111`, the program data account is the one derived from it (`VerifierNotProgram`) and its upgrade authority is none, or the same key that is the upgrade authority of the core (`VerifierNotImmutable`; program data layout: tag u32 at 0, slot u64 at 4, option flag at 12, key at 13); mint is accepted (section 4.7, `MintNotAccepted`).
Effect: writes the job with `state = open`, `service_amount` from Config, `created_at`, `created_slot`. Moves `reward + service_amount` (lamports into the job account, or tokens into the vault with `transfer_checked`) and `verify_pay` lamports into the job account.

**`commit(commitment: [u8; 32])`**
Accounts: worker (s, w), job (w), submission (w, init with `seq = job.commit_count`), system program.
Checks: job open (`JobNotOpen`); `now ≤ deadline` (`DeadlinePassed`); `only_worker` is zero or equals the worker (`WorkerNotAllowed`).
Effect: creates the submission (`state = committed`, `commit_slot`, `job_created_slot`), moves `commit_deposit` lamports into it, `job.commit_count += 1`. Two workers who commit in the same instant both aim at the same sequence number; the second transaction fails and its sender retries with the next number.

**`reveal(artifact_hash: [u8; 32], artifact_len: u32, salt: [u8; 32])`**
Accounts: worker (s), job, submission (w), slot hashes sysvar.
Checks: submission committed (`NotCommitted`) and belongs to worker and job; current slot `> commit_slot` (`RevealTooEarly`) and `≤ commit_slot + REVEAL_SLOTS` (`RevealWindowClosed`); `artifact_len ≤ job.max_artifact_len` (`ArtifactTooLarge`); commitment recomputed equals stored (`CommitmentMismatch`); slot hash of `commit_slot` found (`SeedUnavailable`).
Effect: stores hash, length, seed, `revealed_at`; `state = revealed`. Does not write the job, so reveals of different submissions run in parallel. A reveal is allowed after the job's deadline as long as the commit was before it.

**`judge(witness: Vec<u8>)`**
Accounts: caller (s, w), job (w), submission (w), worker (w), verifier program, config, service_dest (w), payee (w), system program. For a token reward also: mint, vault (w), worker token account (w), service token account (w), poster (w, receives the vault's rent), token program, associated token program. Then the remaining accounts for the verifier.
Checks: job open (`JobNotOpen`); submission revealed (`NotRevealed`), same job and `job_created_slot`; `submission.seq == job.head_seq` (`NotHead`); verifier is `job.verifier` (`VerifierMismatch`); `service_dest` is the address in Config; `service_dest` and, when the verdict names one, the payee are passed writable (a wrong payee is `PayeeMismatch`; a wrong `service_dest`, or either account passed read-only, fails with the framework's account constraint error, so a caller cannot make a payment disappear by the way it builds the transaction); worker token account is the associated token account of the worker and service token account that of `service_dest` (both are created by this instruction when missing, paid by the caller).
Effect: CPI `verdict_v1`, then by `status`:
- **pass**: compute the digest (section 4.2) and store the verdict in the submission, `state = passed`. Pay: `reward` to the worker; `service_amount` to `service_dest`; `verify_pay` to `payee`; `submission.deposit` and `job.bonus` to the worker. Whatever the vault holds above `reward + service_amount` (somebody may have sent tokens to it) goes to the worker too, so that the vault is empty. Close the vault to the poster. `job.state = paid`, `winner`, `winner_digest`, `paid_at`, `bonus = 0`.
- **fail**: store the verdict, `state = failed`. From the deposit, `min(verify_pay, deposit)` goes to `payee`; the rest moves to the job account and is added to `job.bonus`. `head_seq += 1`.
- **pending**: if `now > revealed_at + verdict_timeout_secs`, `state = unjudged` (deposit stays in the submission for the worker) and `head_seq += 1`. Otherwise `VerdictPending`.

Payee rule: when the verdict names a payee that is not zero, the payee account passed must be that address (`PayeeMismatch`). When it is zero, the account is ignored: on a pass `verify_pay` stays in the job for the poster, on a fail the whole deposit goes to the bonus. The caller learns the payee by simulating the call or, for the replay verifier, by reading the attestation.

Side payments never block a payout. The pay to the worker must succeed or the instruction fails; the payments to `service_dest` and to `payee` are skipped when they cannot be delivered:
- A lamport payment is skipped only when its destination is executable or would be left below the rent-exempt minimum for its size. The amount stays where it would have stayed without that payment: in the job for the poster (pass), or in the deposit's share for the bonus (fail).
- A token payment of the service amount is made only when the service token account is an initialized, unfrozen account of the mint that does not require a memo. Otherwise it is skipped and the amount goes to the worker with the reward, so the vault can still be closed.
- The worker's lamports (a SOL reward, the deposit, the bonus) are sent as one transfer of at least `MIN_COMMIT_DEPOSIT`, which an empty account can always receive. A token reward that cannot be delivered because the mint's authority froze the worker's token account makes `judge` fail; the submission then leaves through `force_expire`.

**`skip()`**
Accounts: caller (s), job (w), submission (w).
Checks: job open; submission committed; `seq == head_seq` (`NotHead`); current slot `> commit_slot + REVEAL_SLOTS` (`NotAbandoned`).
Effect: `state = abandoned`; the deposit moves to the job, `bonus += deposit`; `head_seq += 1`.

**`force_expire()`**
Accounts: caller (s), job (w), submission (w).
Checks: job open; submission revealed; `seq == head_seq`; `now > revealed_at + 2 × verdict_timeout_secs` and `now ≥ head_since + 600` (`NotExpired`).
Effect: `state = unjudged`; `head_seq += 1`. No call to the verifier. This is the exit when a verifier cannot be asked. The 600 s give a submission that reaches the head late, with a final verdict waiting, time to be judged first. After that both `judge` and `force_expire` are valid and the one that lands first decides; the runner whose verdict it is has its verify pay as a reason to send `judge` at once.

**`refund()`**
Accounts: caller (s, w), job (w), poster (w). For a token reward also: mint, vault (w), poster token account (w, the poster's associated token account, created when missing), token program, associated token program.
Checks: job open; `now > deadline` (`DeadlineNotReached`); `head_seq == commit_count` (`LiveSubmissions`).
Effect: everything in the job goes to the poster: the vault's whole balance or the lamports of `reward + service_amount`, and `verify_pay`, `bonus`, rent. Vault and job accounts are closed. The `job.returned` event is the record.

**`close_job()`**
Accounts: caller (s), poster (w), job (w), config.
Checks: `state == paid` (`NotTerminal`); the caller is the poster, or `closed_at` is set (`Unauthorized`); `poster` is the poster of the job.
Effect: closes the job account to the poster, whoever sends it: the rent and whatever is left in it (`verify_pay` when the verdict named no payee, a side payment that was skipped). As long as jobs are taken only the poster may remove the on-chain record of a paid job; another program may still want to read it (section 13.4).

**`close_submission()`**
Accounts: caller (s), submission (w), worker (w), job.
Checks (`NotTerminal` otherwise): the submission's state is passed, failed, abandoned or unjudged; or its state is committed or revealed and the account at `submission.job` is not an open job with the same `created_slot` (it is paid, or closed, or a later job at the same address).
Effect: closes the submission to the worker: rent plus whatever deposit it still holds.

Who may do what, in one table:

| Role | Instructions |
|---|---|
| Poster | `create_job`, `close_job` |
| Worker | `commit`, `reveal` |
| Anyone | `judge`, `skip`, `force_expire`, `refund`, `close_submission`; `close_job` once new jobs are stopped |
| Config authority | `set_config` |
| Upgrade authority, until the lock | `initialize` (once), `set_closed` |

### 4.5 Every way money leaves

| From | To | When | Instruction | Signer needed |
|---|---|---|---|---|
| Job (reward) | worker | head submission passes | `judge` | anyone |
| Job (service amount) | `service_dest` | same | `judge` | anyone |
| Job (verify pay) | verdict payee | same | `judge` | anyone |
| Job (bonus) | worker | same | `judge` | anyone |
| Job (everything) | poster | after the deadline with an empty queue | `refund` | anyone |
| Job (rent, unclaimed verify pay) | poster | after paid | `close_job` | poster; anyone once new jobs are stopped |
| Submission (deposit) | worker | pass | `judge` | anyone |
| Submission (deposit) | verdict payee, rest to job bonus | fail | `judge` | anyone |
| Submission (deposit) | job bonus | reveal window missed | `skip` | anyone |
| Submission (deposit and rent) | worker | unjudged, void, or after any end state (rent) | `close_submission` | anyone |
| Vault (anything above reward and service amount) | worker on a pass, poster on a refund | with the payout | `judge`, `refund` | anyone |
| Vault (its rent) | poster | when the vault is closed | `judge`, `refund` | anyone |
| Job (a service amount in tokens that cannot be delivered) | worker | pass, service token account unusable | `judge` | anyone |
| Job (a lamport side payment that was skipped) | poster on a pass, job bonus on a fail | destination cannot receive | `judge`, then `close_job` | anyone, then poster |

There is no other transfer in the program. No instruction takes an amount or a destination from an operator. Destinations are the poster, the worker, the payee named by the job's own verifier, and the `service_dest` written in Config. This describes the programs as published. Until the lock the upgrade authority can replace them, which is why the beta has a limit (section 4.8).

### 4.6 State diagram and exits

```
Job
  open ──judge: head passes──────────────────────────► paid ──close_job──► (closed)
   │
   └──now > deadline and head_seq == commit_count──refund──► refunded and closed

Submission (only the head moves the queue)
  committed ──reveal (slots +1 … +400)──► revealed ──judge: pass──► passed
      │                                       ├──judge: fail──► failed            head_seq + 1
      │                                       ├──judge: pending after timeout──► unjudged   head_seq + 1
      │                                       └──force_expire after 2 × timeout──► unjudged   head_seq + 1
      └──skip after slot +400──► abandoned                                        head_seq + 1
```

What happens when a party disappears:

| Who disappears | Result |
|---|---|
| Poster | Nothing depends on the poster after `create_job`. A pass still pays. After the deadline anyone can send the refund to the poster's address. |
| Worker after commit | `skip` after the reveal window; deposit joins the bonus. |
| Worker after reveal | The verdict still arrives; a pass pays the worker's address without the worker. |
| The named worker of a job | Nobody else may commit; the reward returns after the deadline. |
| All runners | No verdict. `judge` after the timeout marks the submission unjudged, the worker's deposit returns, the queue moves, the reward returns after the deadline. A worker who does not want that can bond and post the verdict itself (section 6.3). |
| The verifier program is broken | `force_expire` at twice the timeout, then as above. |
| API, indexer, site | No effect on chain. The SDK and CLI work against any RPC endpoint. |
| Blob store | Bytes can be re-supplied by anyone who holds them; hashes are on chain. If nobody has the artifact, the run reports `artifact_missing`; if nobody has the check, no verdict arrives and the timeouts apply. |

Upper bound for the return of a reward: `deadline + REVEAL_SLOTS + 2 × verdict_timeout_secs`, because every submission's clocks start at its own commit and reveal, not when it reaches the head. Two additions: 600 s for each submission that has to leave through `force_expire` (when its verifier cannot be asked, or when a token payout cannot be delivered because the worker's token account is frozen), and for a token whose issuer froze the vault, the day it is thawed.

Every timeout in one table:

| Timeout | Length | Starts | What becomes possible when it ends | Who may do it |
|---|---|---|---|---|
| Reveal window | `REVEAL_SLOTS` = 400 slots | the commit's slot | `skip`: the submission is abandoned, its deposit joins the bonus | anyone |
| Verdict timeout | `verdict_timeout_secs`, set per job, 600 to 604,800 s | the reveal | `judge` on a pending verdict marks the submission unjudged | anyone |
| Hard expiry | twice the verdict timeout, and not before the submission has been the head of the queue for 600 s | the reveal | `force_expire`, without asking the verifier | anyone |
| Deadline | set per job, 600 s to 90 days after creation | creation | no more commits; `refund` once the queue is empty | anyone |
| Challenge window (replay) | `challenge_secs`, set per pool | the proposal | the proposed verdict is final | nobody needs to act; `release` frees the lock |
| Vote window (replay) | `vote_secs`, set per pool | the challenge | `resolve` | anyone |
| Unbond delay (replay) | `unbond_delay_secs`, set per pool | `request_unbond`, or `retire` | `withdraw` | anyone; the bond goes to the runner |
| Closing (section 4.8) | `CLOSING_SECS` = 97 days | `set_closed(true)` | `retire`: the bond of a runner that does not come for it starts its way back | anyone |
| Artifact grace (replay) | 300 s | the reveal | a verdict of `artifact_missing` may be proposed | a runner |

### 4.7 Reward mints

- SOL: yes.
- Token program (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`): any mint. A mint with a freeze authority can have the vault frozen by that authority; the site marks it (`MintInfo.canFreeze`). USDC is such a mint.
- Token-2022: accepted only if every extension on the mint is in this list: `MetadataPointer`, `TokenMetadata`, `GroupPointer`, `GroupMemberPointer`, `TokenGroup`, `TokenGroupMember`, `InterestBearingConfig`, `ScaledUiAmount`, `MintCloseAuthority`. Refused, with the reason: `TransferFeeConfig` (the amount locked would not be the amount paid), `TransferHook` (foreign code could stop every exit), `PermanentDelegate` (a third party could empty the vault), `NonTransferable`, `DefaultAccountState` (a frozen vault), `Pausable`, `ConfidentialTransferMint` and its companions, and any extension type the program does not know.
- The list is a constant of the core. Widening it is a new core version; that is deliberate, because it is a safety property of every job.
- Transfers use `transfer_checked`. The replay verifier applies the same rule to bond mints.

### 4.8 The stages of the opening

A program that nobody can change is the goal, and a poor place to start: a mistake could not be repaired, and the deposits of the programs would be gone before anybody uses them. So the three programs open together with a key that can repair them, and are locked together once they have earned it.

| Stage | On chain | What a visitor gets | How it begins |
|---|---|---|---|
| Not open | no programs | Every check runs in the browser. Nothing can be locked. | |
| **Beta** | upgrade authority of all three: one key of the project | Jobs, checks, payouts, bonds and disputes work in full. The site says "Beta" on every page and names the key under `/docs`. A job can hold up to `MAX_REWARDS`, by default 1 SOL or 100 USDC. | `chain up --send` |
| **Locked** | upgrade authority of all three: none | Nobody can change or close the programs. The limit ends by itself. | `chain lock --send` |
| Winding down | `closed_at` is set | No new jobs. Open jobs run to their end under the same check, and what is left goes back to its owners. | `chain wind-down --send`, during the beta only |
| Ended | programs closed | The history stays readable. | the last run of `wind-down` |

**When to lock.** After somebody outside the project has reviewed the programs and the findings are closed, and when others keep more in open jobs than the 1.78 SOL the lock ties up for good (section 15). Before that a lock costs more than it protects.

**What the limit is.** The server names it (`ProtocolInfo.params.maxRewards`), and the site, the CLI and the MCP server refuse a larger reward, or one in a token that is not on that list. The programs do not: somebody who builds the transaction by hand can lock more, at their own risk. The limit is there so that what people lock during the beta stays small, not as a guarantee of the chain.

**Why the lock takes all three at once.** `chain lock` makes the two verifiers final first and the escrow last. The order matters: the escrow takes a verifier that can be changed only as long as it can be changed itself, by the same key. The tool refuses to lock while new jobs are stopped, because nobody could allow them again.

**What stays adjustable after the lock.** The config authority can set the service share of new jobs between 0 and `MAX_SERVICE_BPS` (5%) and name the address that receives it. A job that exists keeps its amount. Setting the authority to nobody ends that too.

**How winding down protects everybody.** Each step can be sent by anyone and pays the rightful owner, so nobody depends on the project to get their money:

1. `set_closed(true)`: no new jobs.
2. Open jobs run to their end. Work that passes is paid, the rest is refunded after the deadline. Runners stay on for as long as a job may need them.
3. Paid jobs, submissions, verdict records and votes are closed, and their deposits return.
4. The project's own bonds are requested back once no open job can need them. Other runners can take theirs out at any time. After 97 days, when no job can be under way, anyone can send home what is still there (`retire`, `withdraw`, `close_runner`).
5. Only when nothing of anybody else is left does the tool close the programs, and their deposits return to the project.

`chain wind-down --send` does whatever can be done at that moment, prints what still waits and until when, and is run again then. `chain reopen --send` undoes step 1 at any time before step 5. The order of step 5 is kept by the tool, not by the chain: until the lock, people rely on the project for it, and the site says so.

**Tested** on the real programs: a wind-down with a paid job, an open answer, a dispute, work nobody answered, a reward and a bond in tokens and a bond nobody came for ends with every account closed and every balance right to the lamport (`programs/test/wind-down.test.ts`); beta, stop, reopen and lock with the tool itself on a local chain (`e2e/stages.test.ts`).

## 5. State verifier

Crate `verifier_state`. No accounts of its own, one instruction (`verdict_v1`).

`check_data` is `StateCheckV1`, 104 bytes, and `check_hash = H(check_data)`; `params_hash` and `artifact_hash` are `H("")`:

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 1 | version | 1 |
| 1 | 32 | target | the account to read |
| 33 | 32 | owner | required owner program; 32 zero bytes: any |
| 65 | 1 | mode | 0 data, 1 lamports, 2 closed |
| 66 | 4 | offset | u32 into account data (mode 0) |
| 70 | 1 | len | 1 to 32 (mode 0); 8 (mode 1) |
| 71 | 1 | op | 0 eq, 1 ne, 2 ge, 3 le. 2 and 3 compare unsigned little endian integers and need `len ≤ 16` |
| 72 | 32 | value | first `len` bytes are used |

`verdict_v1`: remaining account 0 must be `target` (error `TargetMismatch`); malformed data is `BadCheckData`. Mode 0 passes when the owner matches (if required), `offset + len` is inside the data and the comparison holds. Mode 1 compares lamports. Mode 2 passes when the account has no lamports. Answer: `status` pass with reason 0 or fail with reason 30; `score` = the observed value's low 8 bytes; `units = 0`; `output_hash = H(observed bytes)`; `payee` = zero. It never answers pending.

Exact cases. `verdict_v1` first requires `check_hash == H(check_data)` and `artifact_len == 0` (`BadCheckData` otherwise). `owner`, when not zero, is compared in modes 0 and 1; in mode 2 it must be zero. Modes 1 and 2 need `offset = 0` and `len = 8`; mode 2 also needs `op = 0` and `value` zero. The observed bytes are: mode 0, the `len` bytes at `offset`, or nothing when the owner differs or the range is outside the data (then the verdict is fail); modes 1 and 2, the lamports as 8 bytes little endian. `score` is the first 8 observed bytes as u64 little endian, 0 when there are none.

What a state check pays for: the state, at the moment it is asked. It cannot tell who caused it. Two rules follow, and the SDK's flow for state jobs builds them in:

1. A worker makes the condition true only inside a transaction that also judges its own submission at the head of the queue: `[judge or skip on what is ahead, reveal, the action, judge]`. Then no other submission can be paid for that action.
2. A revealed submission at the head can be failed by anyone while the condition is still false. So a worker never reveals earlier than in that transaction.

The flow for an agent: T1 `commit` (empty artifact). Then wait until every earlier submission is resolved or its reveal window has closed, which takes at most 400 slots because all of them committed earlier. T2: `skip` those that lapsed, `judge` those that revealed (they fail while the condition is false), `reveal`, the action, `judge`. If T2 cannot land inside the worker's own window, the worker lets the commit lapse and starts again; the lapsed deposit joins the bonus of whoever finishes. A condition that becomes true through somebody else's unrelated action pays whoever is at the head then; posters choose conditions that only the wanted work makes true, or name the worker. Posters set `verify_pay = 0`.

## 6. Replay verifier

Crate `verifier_replay`. It records which pool a job uses, holds runner bonds, takes verdict proposals, runs the dispute rules and answers `verdict_v1` from its records. It does not run checks; runners do, with the engine named by the pool.

`check_data` is `ReplayCheckV1`, 45 bytes: version u8 = 1, pool Pubkey, fuel_limit u64, reserved 4. `check_hash` is the hash of the check program.

### 6.1 Accounts

**Pool**, PDA `["pool", creator, nonce as u64 LE]`, 208 bytes. Created by anyone, never changed.

| Offset | Size | Field |
|---|---|---|
| 0 | 8 | discriminator |
| 8 | 1 | version (1) |
| 9 | 1 | bump |
| 10 | 2 | slash_to_party_bps: share of a slashed lock that goes to the party that was right; the rest goes to the voters who were right |
| 12 | 32 | creator |
| 44 | 8 | nonce |
| 52 | 32 | bond_mint (`NATIVE_MINT` for SOL) |
| 84 | 8 | lock_amount |
| 92 | 4 | challenge_secs (60 to 86,400) |
| 96 | 4 | vote_secs (300 to 259,200) |
| 100 | 4 | unbond_delay_secs (at least challenge_secs + vote_secs) |
| 104 | 8 | quorum_weight (at least lock_amount) |
| 112 | 8 | max_fuel |
| 120 | 32 | engine_id: SHA-256 of the engine file the pool's runners must use |
| 152 | 8 | created_at |
| 160 | 48 | reserved |

`slash_to_party_bps`, `creator`, `nonce` and `created_at` are not part of `PoolInfo` in INTERFACE; they are read from chain by whoever needs them.

**Runner**, PDA `["runner", pool, authority]`, 192 bytes. A SOL bond is held in this account's lamports; a token bond in the associated token account of this PDA. No pool-wide vault, so runners do not contend.

| Offset | Size | Field |
|---|---|---|
| 0 | 8 | discriminator |
| 8 | 1 | version (1) |
| 9 | 1 | bump |
| 10 | 2 | reserved |
| 12 | 32 | pool |
| 44 | 32 | authority |
| 76 | 8 | bonded (includes locked, excludes unbonding) |
| 84 | 8 | locked |
| 92 | 8 | unbonding |
| 100 | 8 | unbond_at |
| 108 | 8 | verdicts |
| 116 | 4 | challenges |
| 120 | 4 | votes |
| 124 | 4 | disputes_won |
| 128 | 4 | disputes_lost |
| 132 | 8 | slashed |
| 140 | 8 | last_active |
| 148 | 44 | reserved |

**Attestation**, PDA `["att", submission]`, 480 bytes. One per submission, reused across rounds.

| Offset | Size | Field |
|---|---|---|
| 0 | 8 | discriminator |
| 8 | 1 | version (1) |
| 9 | 1 | bump |
| 10 | 1 | state: 0 none, 1 proposed, 2 challenged, 3 final |
| 11 | 1 | outcome: 0 none, 1 unchallenged, 2 proposed_stands, 3 challenge_wins |
| 12 | 32 | submission |
| 44 | 32 | job |
| 76 | 32 | pool |
| 108 | 32 | rent_payer |
| 140 | 4 | round |
| 144 | 123 | proposed: Claim |
| 267 | 123 | challenge: Claim |
| 390 | 8 | challenge_ends_at |
| 398 | 8 | vote_ends_at |
| 406 | 8 | votes_proposed (weight) |
| 414 | 8 | votes_challenge |
| 422 | 8 | votes_neither |
| 430 | 4 | voters |
| 434 | 4 | votes_settled |
| 438 | 1 | final_side: result of the last resolved round. 0 none or undecided, 1 proposed, 2 challenge, 3 neither (both claims wrong) |
| 439 | 1 | locks_released: bit 0 proposer, bit 1 challenger |
| 440 | 8 | slash_pot: what the last `resolve` set aside for the voters who were right. It does not change while votes are settled. |
| 448 | 8 | winning_weight |
| 456 | 8 | submission_commit_slot: `commit_slot` of the submission this record was opened for |
| 464 | 16 | reserved |

`Claim`, 123 bytes: runner account (32), status (1), reason (2), score (8), units (8), output_hash (32), digest (32), at (8).

**Vote**, PDA `["vote", attestation, round as u32 LE, runner account]`, 96 bytes: discriminator (8), version (1), bump (1), side (1: 1 proposed, 2 challenge, 3 neither), reserved (1), attestation (32), runner (32), round (4), weight (8), reserved (8).

### 6.2 Instructions

Accounts, for all instructions of this program: the signer named; the pool; each runner account that is written (and, in a token pool, the mint, the token accounts of those runner accounts and the token program); the attestation where one is involved; the core job and submission, read only. A call in the wrong state of an attestation or a vote fails with `WrongState`.

**`create_pool(args)`**: anyone. Args are the pool fields. Checks the ranges above, `slash_to_party_bps ≤ 10,000`, `lock_amount > 0` and `max_fuel > 0` (`InvalidPool`), and the mint rule of section 4.7 (`MintNotAccepted`).

**`bond(amount)`**: authority (s), the core's config. Creates the runner account if needed, moves the amount in, `bonded += amount`. Refused once new jobs have been stopped for `CLOSING_SECS` (`Closed`).

**`request_unbond(amount)`**: authority (s). Needs `amount ≤ bonded − locked` (`BondLocked`). `bonded −= amount`, `unbonding += amount`, `unbond_at = now + unbond_delay_secs`.

**`retire()`**: anyone, with the core's config. Only after new jobs have been stopped for `CLOSING_SECS` (`NotClosed`), when no job can need a bond any more. Does what `request_unbond` does with everything that is free, for a runner that does not come for its bond.

**`withdraw()`**: anyone. After `unbond_at` (`UnbondNotReady`). Sends `unbonding` to the runner's authority.

**`close_runner()`**: anyone. When `bonded`, `locked` and `unbonding` are all zero (`BondLocked` otherwise). Closes the runner account and returns its rent to the authority.

Counters of a runner account: `verdicts`, `challenges` and `votes` grow by one in `propose`, `challenge` and `vote`; `disputes_won` and `disputes_lost` grow for the two parties in `resolve`; `slashed` adds up what the runner lost; `last_active` is set by each of these, and by `bond`, `request_unbond` and `withdraw` when the runner sends them itself.

**`propose(status, reason, score, units, output_hash, digest)`**: runner authority (s). Accounts: core job, core submission, pool, runner (w), attestation (w, created on first use, rent from the signer), system program.
Checks: job and submission are owned by the core program (its address is a constant of this verifier) and belong together; `job.verifier` is this program and the job is open (`JobNotOpen`); `check_data.pool` is the pool (`PoolMismatch`); submission state is revealed (`NotRevealed`); attestation state is none (`AlreadyProposed`) and every vote of earlier rounds is settled, `votes_settled == voters` (`VotesUnsettled`; anyone can settle them, so the proposer does it in the same transaction); `job.verdict_timeout_secs ≥ challenge_secs + vote_secs + 600` (`TimeoutTooShort`: such a job could expire before any verdict is final, so runners do not serve it); `units ≤ check_data.fuel_limit ≤ pool.max_fuel` (`FuelOverLimit`); `status` is 1 (pass) or 2 (fail) and `reason` is 0 exactly when it is a pass (`InvalidClaim`); the digest recomputed from the job's `check_hash` and `params_hash`, the submission's `artifact_hash` and `seed`, and the claim fields equals `digest` (`DigestMismatch`); a claim with reason 20 (`artifact_missing`) only when `now ≥ revealed_at + 300` (`GraceNotOver`; 300 s is `artifactGraceSecs`, a constant of this verifier); runner's free bond `≥ lock_amount` (`BondTooLow`).
Effect: `locked += lock_amount`; stores the claim and `submission_commit_slot`; clears the challenge claim, `vote_ends_at`, the three vote weights, `voters`, `votes_settled`, `locks_released`, `outcome`, `final_side`, `slash_pot` and `winning_weight`; `state = proposed`; `challenge_ends_at = now + challenge_secs`. `rent_payer` is set when the account is created and does not change.

A record left over from an earlier submission at the same address (section 4.1, `job_created_slot`) is recognised by `submission_commit_slot` differing from the submission's `commit_slot`. `release`, `resolve` and `settle_vote` do not look at the core submission; they work on the record's own state, so a leftover is wound up like any other record. `challenge` and `vote` refuse a leftover (`AttestationMismatch`), and `verdict_v1` answers pending for it. `propose` treats a leftover as state none once it is wound up: its state is none or final, no party lock is still held (the proposer's bit of `locks_released` is set, and the challenger's too when the record holds a challenge) and `votes_settled == voters`. Until then `propose` fails with `VotesUnsettled`; anyone may send the three calls, so the proposer sends them first. `propose` then overwrites the record and keeps counting `round` upward. `close_attestation` may close a leftover that is wound up.

**`challenge(status, reason, score, units, output_hash, digest)`**: another runner of the pool (s). Checks as `propose`, except that the attestation's state must be proposed where `propose` wants none and that the grace rule for reason 20 does not apply (a pass proposed for an artifact that was never uploaded can be challenged at once), plus `now < challenge_ends_at` (`ChallengeWindowClosed`), digest differs (`SameVerdict`), not the proposer (`SelfChallenge`). A second challenge in a round is `AlreadyChallenged`. Effect: lock, store, `state = challenged`, `vote_ends_at = now + vote_secs`.

**`vote(side)`**: a runner of the pool that is neither party (`PartyCannotVote`), once per round (`AlreadyVoted`), before `vote_ends_at` (`VoteWindowClosed`), with free bond `≥ lock_amount` (`BondTooLow`). Effect: `locked += lock_amount`; creates the vote with `weight = bonded`; adds the weight to the side.

**`resolve()`**: anyone, state challenged, `now ≥ vote_ends_at` (`VoteWindowOpen`).
- Let `total` be the sum of the three weights. If `total ≥ quorum_weight` and one of `proposed` or `challenge` is strictly larger than each of the other two: that side wins. The losing party's lock is slashed: `slash_to_party_bps` of it moves to the winning party's runner account, the rest becomes `slash_pot`. The winning party's lock is released, and both bits of `locks_released` are set. `state = final`, `final_side`, `outcome`, `winning_weight`.
- If `total ≥ quorum_weight` and `neither` is strictly larger than each of the other two: both claims are wrong. Both parties' locks are slashed in full into `slash_pot`, `final_side = 3`, `winning_weight = votes_neither`.
- Otherwise (no quorum or a tie): both locks are released and nobody is slashed, `final_side = 0`.
- In these two cases the round ends without a verdict: the claims and both end times are cleared, both bits of `locks_released` are set, `round += 1`, `state = none`, and any runner may propose again once the round's votes are settled. `final_side`, `slash_pot`, `winning_weight`, `voters` and `votes_settled` stay as they are until then, because `settle_vote` needs them.

Where the slash pot is held: with the attestation. In a SOL pool it is lamports of the attestation account; in a token pool it is the associated token account of the attestation PDA, created by `resolve` when something is slashed and closed by `close_attestation`.

**`settle_vote()`**: anyone, for one vote account after its round is resolved (`NotResolved`). A vote on the side named by `final_side`: lock released, plus `slash_pot × weight / winning_weight`, rounded down, paid from the pot into the voter's runner account and added to its `bonded`. A vote for the losing party when the other party won: the lock is slashed and paid to the winning party, into its runner account and added to its `bonded`, or, when that account has been closed, to its authority's address (in a token pool the authority's associated token account); the caller passes the authority and the runner address must derive from it. Any other vote (`neither` when a party won, a vote for either party when both claims were wrong, any vote in an undecided round): lock released. The vote account is closed to the voter. `votes_settled += 1`. What rounding leaves in the pot goes to `rent_payer` when the attestation is closed. INTERFACE's `claimVoteShare` sends this for every unsettled vote of the caller on that submission and answers `nothing_due` when there is none.

**`release()`**: anyone, with the pool, the attestation and the proposer's runner account, state proposed and `now ≥ challenge_ends_at` (`ChallengeWindowOpen` before that). Sets `state = final`, `outcome = unchallenged`, `final_side = 1`, releases the proposer's lock and sets its bit in `locks_released`.

**`close_attestation()`**: anyone, when the core submission is no longer revealed (or is closed, or the record is a leftover), both parties' locks are released or slashed (`WrongState` otherwise) and `votes_settled == voters` (`VotesUnsettled`). Rent and pot remainder return to `rent_payer`.

**`verdict_v1`** (the interface of section 4.3): remaining account 1 is the authority of the runner whose claim stands, because that is where the core sends the pay. Remaining account 0 must be the attestation PDA of the submission (`AttestationMismatch` otherwise, so that leaving it out cannot fake "pending"). If the account does not exist or `state` is none or challenged: pending. If proposed and `now < challenge_ends_at`: pending. If proposed and the window is over, or final: answer with the claim of `final_side` (proposed when unchallenged) and `payee` = that runner's authority.

### 6.3 What the rules add up to

- A verdict becomes final `challenge_secs` after the first proposal unless a bonded runner disagrees.
- Disagreement costs the wrong party its lock, and when voters find both claims wrong it costs both. Those two locks go to the voters who said so, by voting weight, so a party that also votes through other runners wins part of them back; while honest runners hold most of the voting bond, a round of two false claims costs its author at least one lock. A round that the vote does not decide (no quorum or a tie) costs nothing and is cancelled, so where too little honest bond votes, a challenger can delay a verdict until the job's verdict timeout. The submission is then unjudged: its deposit returns and it loses its place in the queue, which is the opening for the copy described in `THREATS.md` T4. No verdict is paid on a false claim this way.
- A wrong verdict that pays needs: nobody with a bond in the pool challenging inside the window, or more voting weight for the lie than for the truth with the quorum met. The site shows, per job, the reward next to the pool's lock and quorum so a poster can judge the margin; a reward far above the lock gets the warning `reward_exceeds_bond`.
- A dispute needs a voter that is neither party. One runner alone can therefore not defend its own proposals: anyone who bonds one lock could challenge each of them, no vote would be possible, and every round would end undecided. A pool is usable when at least two runners with separate keys really run and the bond that votes reaches `quorum_weight`. Version one starts its default pool with two such runners, each holding at least the quorum weight, so that whichever of them is a party, the other can decide the vote (section 16). The reference runner also keeps two locks of its bond free at all times, one to challenge and one to vote, and never spends them on proposals.
- A worker may be the runner of its own submission. With one lock of free bond in the job's pool it sends `propose` with the true verdict in the same transaction as `reveal`. The seed can be computed as soon as the commit's slot has passed (section 4.2), so the check can be run before revealing. The claim is the first of its round and anyone may challenge it like any other; a false one loses the lock. The proposal then needs no other runner's free bond, and nobody can put a false claim in first. That answers two attacks in `THREATS.md`: using up the pool's bond (T15) and the round of two false claims (T20). A challenge against the worker's claim is still decided by the pool's voters, so this does not replace an honest quorum. The SDK and the CLI offer this as an option of the submit flow (section 11.5).
- A vote counts with the voter's whole bond and puts one lock at risk. The pool's safety therefore rests on honest runners holding most of the voting bond, not on the size of the penalty. Weighting a vote by the amount put at risk is a matter for a later replay verifier, which is a new program and no change to the core.
- Capacity grows with bond: every proposal, challenge and vote locks `lock_amount` until its window ends, so the number of verdicts in flight is bounded by the bond in the pool.
- Runners are paid per verdict by the job: `verify_pay` of each judged submission goes to the runner whose claim became the verdict (from the poster on a pass, from the worker's deposit on a fail). Nothing is minted.

## 7. Token

What the token is for: it is the bond of the default pool. To post, challenge or vote on replay verdicts a runner locks an amount of the pool's bond mint per verdict in flight; more replay jobs need more bond locked.

How it works with an ordinary mint launched elsewhere, and before it exists:

1. At launch the default pool is a SOL pool (`bond_mint = NATIVE_MINT`). Everything works.
2. When the mint exists, somebody sends one `create_pool` transaction with `bond_mint` = that mint. No program changes.
3. `TOKEN_MINT` is set in the site and API config. The API then reports the token pool as `ProtocolInfo.defaults.poolId` once it has at least the number of runners set in config, and the site's bond screen shows the token. Until then those places show the SOL pool. Nothing is hidden and no code changes.
4. Jobs already posted keep the pool they named.

The mint must be a plain token-program mint or a token-2022 mint whose extensions are all in the list of section 4.7. That is a condition on where the token is launched.

Parameters that are money (lock amount, verify pay, deposits, `service_bps`) are chosen at deployment; they are not part of this document. The programs hold them as fields: `Config.service_bps`, `Pool.lock_amount`, `Pool.quorum_weight`, and per job `verify_pay` and `commit_deposit`.

## 8. Sandbox engine and the check interface

### 8.1 One file

The engine is a Rust crate around the interpreter `wasmi` (exact version `=2.0.6`, features `std`, `validate`, `deterministic`, `portable-dispatch`) built for `wasm32-unknown-unknown`. The build output, `engine.wasm`, is the definition of the sandbox. `engine_id = SHA-256(engine.wasm)` is stored in each pool. Runners, CLI, MCP server and browser load this file (Node and browsers run it with their WebAssembly support), verify its hash, and call one export:

```
e_alloc(len: u32) -> ptr
e_run(check_ptr, check_len, params_ptr, params_len, artifact_ptr, artifact_len, seed_ptr, fuel_limit: u64) -> ptr
```

Result at `ptr`, packed, little endian: status u8 at 0, zero at 1, reason u16 at 2, score u64 at 4, units u64 at 12, output_len u32 at 20, digest at 24 (32 bytes), output bytes from 56. A slicing variant lets the page show progress and stop on request; the total is identical: `e_run_begin(same arguments as e_run) -> handle`, `e_run_step(handle, max_units: u64) -> i32` (0 still running, 1 finished), `e_run_result(handle) -> ptr`. `e_run_used(handle) -> u64` says how many units a run has used so far, for the progress on the page.

The build must be reproducible (pinned toolchain, `--locked`, a container image), so that anyone can rebuild `engine.wasm` from source and get the same hash. The site serves it at `/engine/<engine_id>.wasm` and loads it in a worker, compares the hash of the bytes and then calls `WebAssembly.compile`, so that compiling 1.43 MB and running a check never block the page. Where the browser or a filter refuses the worker, or its script says nothing for five seconds, the same engine runs on the page itself in slices of a million units; the verdict is the same. The file is also there packed into JSON at `/engine/<engine_id>.json` (section 11.1).

### 8.2 Engine rules

| Rule | Value |
|---|---|
| Fuel | on; `units = fuel_limit − remaining`; out of fuel ends the run with reason 2 and `units = fuel_limit` |
| Floating point | off (`Config::floats(false)`): a check that contains float types or instructions is rejected (reason 10). No NaN differences can arise. |
| Other proposals | on: mutable globals, sign extension, multi value, bulk memory, reference types. Off: SIMD, relaxed SIMD, threads, memory64, multi memory, tail calls, extended const, custom page sizes, wide arithmetic. |
| Compilation | eager |
| Call depth | 1,000 frames (`set_max_recursion_depth`), counted, so it is the same on every host |
| Memory | check: 64 MiB; each guest: 16 MiB; growth beyond returns −1 |
| Instances | the check plus at most 4 guests; a fifth `guest_load` returns −1. A guest lives until the run ends and keeps its memory between calls. |
| Tables | at most 65,536 elements each |
| Over the limits at load | a check whose initial memory or table is over the cap is rejected (reason 10); a guest like that, or one whose start function traps, makes `guest_load` return −1. A guest's start function draws on the fuel of the whole run; when that runs out the run ends with reason 2. |
| Start function | allowed, metered |
| Values and locals | value stack 1,000,000 bytes; 1,000,000 locals in a module |
| Size of a module | a guest at most 1 MiB; in every module at most 1,000 globals, 10,000 functions, 100 tables, 1,000 segments, and 32 parameters or results of a function (the interpreter's strict limits). Over it: rejected as above. |
| Clock, network, randomness, files | none exist. The only inputs are parameters, artifact and seed. |

### 8.3 Check interface `check.v1`

A check is a WebAssembly module that exports `memory` and `check() -> i32` (1 pass, 0 fail, anything else is reason 4) and may import from module `host`. A module without the exports, or with an import that is not listed here, ends with reason 4 and 0 units; one whose data or element segment does not fit into its memory or table ends with reason 3 and 0 units.

| Import | Meaning |
|---|---|
| `params_len() -> i32` | length of the parameter bytes |
| `params_read(dst: i32, off: i32, len: i32)` | copy into the check's memory; out of range is reason 4 |
| `artifact_len() -> i32`, `artifact_read(dst, off, len)` | same for the artifact |
| `seed(dst: i32)` | write the 32 seed bytes |
| `output(ptr: i32, len: i32)` | set the output (at most 4,096 bytes; the last call wins). Kept only when the run ends with reason 0 or 1. |
| `set_score(score: i64)` | set the score, read as u64 |
| `fuel_used() -> i64` | units used so far in this run, by the check and its guests together |
| `guest_load(src: i32, off: i32, len: i32) -> i32` | instantiate a module from the artifact (`src = 0`), from the parameters (`src = 1`) or from the check's own memory at `off` (`src = 2`) as a guest. Returns a handle 0 to 3, or −1 if it is not a valid module, has imports, or lacks the guest exports. |
| `guest_call(handle: i32, in_ptr: i32, in_len: i32, out_ptr: i32, out_cap: i32, fuel_limit: i64) -> i64` | call the guest's `run`. Returns the number of bytes written to `out_ptr`, or −2 guest trapped, −3 guest used up `fuel_limit`, −4 result larger than `out_cap`. A handle that was never given out is reason 4. A guest has no imports, so it cannot call another one. If the whole run is out of fuel the run ends with reason 2, also when the guest's own limit is reached in the same step. |

A guest is a module with no imports that exports `memory`, `alloc(len: i32) -> i32` and `run(ptr: i32, len: i32) -> i64` (pointer in the high 32 bits, length in the low 32). Guest and check share one fuel meter; `fuel_limit` caps one call, and the check learns what a call used from `fuel_used()` before and after it. This is how a check runs submitted code against a reference.

Host calls that copy bytes charge 1 unit per 64 bytes copied, rounded up, in addition to the call itself, so that copying cannot be used to burn runner time without fuel. `guest_load` charges 1,000 units, 8 per byte of the module, 1 per 64 bytes copied and 1 per 64 bytes of memory and table the guest starts with, because compiling and clearing take time as well.

Output convention for templates: the output is one short English sentence in UTF-8 that a person can read, for example `Rows add up to 1,840`. It is shown as `Verdict.outputText` and is untrusted like all text.

### 8.4 What a run is

Given check bytes, parameter bytes, artifact bytes, seed and fuel limit:
1. Validate and compile the check under the rules above. Rejected: fail, reason 10, units 0.
2. Instantiate with the fuel limit, run the start function and `check()`.
3. Map the end of the run to status and reason (section 4.3), take score and output, hash, compute the digest.

A host that has no memory left to give is not a verdict. The run then ends with the error `engine_failure` and nothing is proposed.

A runner additionally: fetches the three blobs by hash and verifies them; if the artifact cannot be fetched for `artifactGraceSecs` (300) after the reveal it proposes fail with reason 20, units 0 and no output; if the check or the parameters cannot be fetched it proposes nothing. After proposing, it uploads the output bytes as a blob (named by `output_hash`) so that others can read the sentence.

### 8.5 Measured

A throwaway build of this engine (wasmi 2.0.6, the rules of 8.2, the interface of 8.3 with one guest, without the per-byte copy charge, `fuel_used` and `guest_load` from memory, and with a guest that used up the whole run's fuel still reported to the check as −3) was run on 22 test cases: a tight loop, out of fuel, recursion at depths 100 to 100,000, memory growth to the cap, a module with floats, guest calls that succeed, trap, run out of their own limit, carry imports or are not modules, and a Rust check (SHA-256, `no_std`) compiled with the stock compiler.

| Question | Result |
|---|---|
| Same verdict, units, output and digest everywhere? | **Measured** with the finished engine: 125 cases are equal byte for byte in two native x86-64 builds (dispatch by tail call and portable) and in `engine.wasm` under Node 24, Chromium and Firefox. |
| Does the `wasm32` build work with the interpreter's default dispatch? | **Measured**: no. It overflows the host stack in V8. The engine must be built with `portable-dispatch`. This is the reason that feature is in the pinned list. |
| Is call depth the same on both hosts? | **Measured**: depth 998 passes and 999 traps on both. |
| Do Rust `no_std` checks pass the no-float rule? | **Measured**: yes, all eight templates do, also the ones that read JSON. |
| Size of `engine.wasm` | **Measured**: 1,427,073 bytes, built with `opt-level = "s"`. |
| Does a second build give the same file? | **Measured**: yes, on this machine with the pinned toolchain (`tools/build-engine.sh`). Another machine has not tried yet. |

Reading: with the default fuel limit of 2,000,000,000 a worst-case check takes several seconds in a browser tab. The templates use far less; a formula check takes a few milliseconds. Not measured: Safari, phones, ARM hosts. If they are slower, only the default fuel limit changes.

## 9. Blobs, metadata, manifests

**Blob**: any byte string, named by its SHA-256. Kinds: check program, parameters, artifact, job metadata, a job's source files, check output, template manifest, engine file. Limits in INTERFACE 6.4. A blob is valid if its hash matches; where it came from does not matter.

**Job metadata** (`meta_hash`), UTF-8 JSON, at most 16,384 bytes:

```json
{ "v": 1, "title": "…", "description": "…", "tags": ["…"],
  "jobType": { "id": "ledger.reconcile", "version": 1 },
  "template": { "id": "table.sums", "version": 1 },
  "inputs": [ { "name": "invoices-q3.txt", "hash": "…", "len": 5120, "mime": "text/plain" } ] }
```

`jobType` and `template` may be null. `inputs` are the source files the worker is given (at most 8, each at most 1,048,576 bytes); `JobInput.preview` and `JobInput.url` in INTERFACE are added by the API from the blob. Everything in the metadata is untrusted text. The check that matters is `check_hash`; a template named here is believed only if the registry lists that hash for it.

**Parameters** of template jobs, encoder `json-canonical-v1`: one JSON object whose keys are the form field keys in ascending order, written without white space, exactly as `JSON.stringify` writes it. Values: `text`, `textarea`, `integer`, `decimal`, `address`, `hex` and `select` fields are JSON strings (integers as decimal digits, so no precision is lost); a `json` field is the JSON value itself; a `file` field is the file as base64 with padding. An optional field that is left empty is left out; a check treats an absent key and an empty string the same. A check must accept any valid JSON object, so nothing depends on the exact spelling; the hash on chain commits to whatever bytes were uploaded.

Encoder `state-v1`: the form values of `chain.condition` packed as `StateCheckV1` (section 5); there is no parameter blob. Fields: `target` (address, required); `mode` (select `lamports`, `data`, `closed`; required); `op` (select `ge`, `le`, `eq`, `ne`; required); `value` (text, required: a decimal number, in lamports for mode `lamports`; for `eq` and `ne` also `0x` followed by the hex of exactly `len` bytes); `owner` (address, optional); `offset` (integer, optional, empty means 0); `len` (select 1, 2, 4, 8, 16, 32; optional, empty means 8). A decimal `value` is written as an unsigned little endian integer of `len` bytes and is a field error when it does not fit. `offset` and `len` count only for mode `data`; mode `lamports` writes offset 0 and len 8. The form fields carry a `when` (INTERFACE section 9), so a form leaves out what a mode does not use; the encoder ignores such a value when one comes all the same. For mode `closed` it ignores `op`, `value`, `owner`, `offset` and `len` and writes op 0, value zero, owner zero, offset 0 and len 8, as section 5 requires. `ge` or `le` together with `len` 32 is a field error, because those two compare integers of at most 16 bytes. Encoder `raw`: `JobDraft.checkBytes` is the check program and the single form field `params` (a file, may be empty) is the parameter blob.

**Template manifest**, JSON, content addressed:

```json
{ "v": 1, "id": "table.sums", "version": 1, "abi": "check.v1",
  "label": "…", "summary": "…", "rule": "Rows add up to {total}",
  "covers": "…", "notCovered": "…", "complete": false,
  "checkHash": "…", "checkLen": 48211, "fuelLimit": "200000000",
  "fields": [ { "key": "…", "label": "…", "help": "…", "type": "…", "required": true, "maxLen": null, "min": null, "max": null, "options": null, "example": "…", "when": null } ],
  "artifact": { "description": "…", "accept": ".csv,.txt,text/csv,text/plain", "maxLen": 262144 },
  "source": { "repo": "…", "commit": "…", "path": "…", "build": "…" },
  "samples": [ { "label": "…", "values": {}, "artifactText": "…", "expect": "pass" }, { "label": "…", "values": {}, "artifactText": "…", "expect": "fail" } ],
  "vectors": [ { "name": "…", "paramsHex": "…", "artifactHex": "…", "seedHex": "…", "fuelLimit": "…",
                 "expect": { "status": 1, "reason": 0, "score": "0", "units": "…", "outputHash": "…", "digest": "…" } } ] }
```

`TemplateInfo` in INTERFACE is this manifest minus `v`, `abi`, `vectors` and `source`, with `sourceUrl` built from `source` and `verifier` set to the replay verifier.

- `rule` names required fields only. It is filled in for `JobCheck.ruleText` by replacing each `{key}` once with the field's value as text, without scanning the result again.
- `when` of a field is null or `{ "key": …, "in": […] }` and may be left out. A field whose condition does not hold is left out of the parameters. `rule` names no field that has a `when`.
- `complete` is the author's statement that passing the check is the whole job. `false` means worthless work that fits the rule passes too.
- `samples` come in pairs, pass then fail, differing by one character; more than one pair is allowed. Where the work fits on one line, the first pair has no line break.
- `vectors` are what a build of the check must reproduce bit for bit; the build plan uses them as the finish test.

A **job type** is a second small JSON document: `{ v, id, version, label, summary, verifier, templateId, encoder, fields, defaults }`, exactly `JobTypeInfo`.

## 10. Templates and job types in version one

Templates are checks written once, with parameters. Each states what it covers and what it does not, and that sentence is shown on every job that uses it. Rows of text are split on line feeds, trimmed of white space and carriage returns, and empty rows are dropped. Row, line, case and character numbers in sentences start at 1, and a character position is counted in the text after trimming. A whole number may start with `-`. Counts in sentences use a comma every three digits.

| Template | Fields | Work | Passes when | Sentences (pass; fail) | `complete` |
|---|---|---|---|---|---|
| `text.placeholders` v1 | `placeholders` (tokens separated by spaces) | text | Every token occurs at least once, and every `{…}` group in the work (from `{` to the next `}` on the same line) is one of the tokens. | `Both placeholders kept`, `3 placeholders kept`; `{count} is missing`, `{user} is not a known placeholder` | no |
| `table.sums` v1 | `total`; `column` (optional) | With `column`: CSV, first row is the header, comma separated, a field may be wrapped in double quotes. Without: whole numbers separated by line breaks or `+`. | Every value in the column (or every number) is a whole number of at most 30 digits and they add up to `total`. Score: the sum's low 64 bits. | `Rows add up to 1,840`; `Rows add up to 1,841`, `Row 3 is not a whole number`, `There is no column named amount`, `There are no rows` | no |
| `json.schema` v1 | `fields` (`name:type` pairs separated by spaces; types `text`, `number`, `integer`, `date`, `boolean`) | one JSON object, nesting at most 32 deep, no repeated keys | Each named field exists with its type: `text` a string that is not empty, `number` any JSON number, `integer` a number without fraction or exponent, `date` a string `YYYY-MM-DD` that is a real calendar day, `boolean`. Other fields are allowed. Numbers are checked as text; nothing is converted to floating point. | `id, due and total all fit`, `id fits`; `due must be a date`, `total is missing`, `This is not valid JSON`, `Expected one object` | no |
| `text.lines` v1 | `maxLen` | text | There is at least one line and none is longer than `maxLen` characters (Unicode scalar values). Score: the longest line. | `3 lines, longest 38`; `Line 2 has 47 characters`, `There are no lines` | no |
| `list.phones` v1 | `rows` | one number per row | Every row is `+`, a digit 1 to 9, then 7 to 14 more digits, and the number of rows is `rows`. | `3 numbers in form`; `Row 2 is not in international form`, `Expected 3 rows, found 2` | no |
| `list.sorted` v1 | `min` | one entry per row | Each row is greater than the one before (compared by Unicode code point), so nothing occurs twice, and there are at least `min` rows. | `5 entries, in order`; `pear is there twice`, `apple is out of order`, `Only 3 of 4 entries` | no |
| `code.match-reference` v1 | `reference` (a guest module), `cases` (1 to 10,000), `maxFuelPercent` (1 to 99), `inputMin`, `inputMax` (bytes, 0 to 65,536), `generator` (a guest module, optional) | a guest module | On `cases` inputs generated from the seed, the work's `run` returns exactly what the reference returns, and over all cases it uses at most `maxFuelPercent` percent of the fuel the reference uses. Details below. Score: the fuel the work used. | `All 200 cases match at 61% of the fuel`; `Case 17 differs`, `Case 17 ran out of fuel`, `Used 96% of the reference's fuel, limit 80%`, `The work is not a valid module`, `The reference failed on case 3` | yes |
| `formula.fit` v1 | `rows` (`input=output` pairs separated by spaces, whole numbers), `maxLen` (1 to 120) | one line of whole number arithmetic in `n` | The formula gives the output of every row and has at most `maxLen` characters, spaces not counted. Details below. Score: the formula's length. | `All 5 rows fit`; `n = 1 gives 0, expected 1`, `n = 3 divides by zero`, `n = 100 overflows`, `The formula has 27 characters, limit 24`, `Character 7 is not allowed`, `This is not a formula`, `Expected one line`, `The rows are too few to mean anything` | yes |

`code.match-reference` in detail. The reference and the generator are loaded from the parameters, the work from the artifact. For case `i` from 0 (sentences call it case `i + 1`): the input is what the generator's `run` returns for the 40 bytes `seed ‖ i as u64 LE`, and `inputMin` and `inputMax` are then ignored. Without a generator it is random bytes from one xorshift64* stream that runs on from case to case. Its state `x` starts as the first 8 seed bytes read as u64 little endian, or `0x9E3779B97F4A7C15` when those are zero; one step is `x ^= x >> 12; x ^= x << 25; x ^= x >> 27` and yields `x × 0x2545F4914F6CDD1D` modulo 2^64. Each case takes one step for the length, `inputMin + value mod (inputMax − inputMin + 1)`, then as many steps as needed for the bytes, 8 per step, little endian. The generator and the reference run with all the fuel the run has left. A generator that fails or a reference that fails stops the check with `The generator failed on case 3` or `The reference failed on case 3`. A work that traps gives `Case 17 trapped`, one that returns more than allowed `Case 17 returned too much`. Fuel is measured with `fuel_used()` around each call and so includes the guest's `alloc` and the copying, alike for both. The reference runs first and its fuel `r` is measured; the work then runs with a limit of `4 × r + 10,000`. A result may be at most 65,536 bytes. After all cases the work passes when every result matched and `W × 100 ≤ R × maxFuelPercent`, where `W` and `R` are the sums of the fuel used. The percent in the sentences is `W × 100 / R` rounded up. Two consequences: the reference itself, or the reference with a byte changed, uses 100 percent and fails; and because the inputs come from the seed, which does not exist until after the commit, a table of answers cannot pass. `reference` and `generator` travel as base64 inside the parameter blob, whose limit is 262,144 bytes, so together they can be at most 190,000 bytes; the work itself may be 1 MiB. A reference that traps, runs out of fuel or returns too much on a generated input fails every submission; the post flow runs generator and reference on a sample seed, refuses a draft where they fail, and sets the job's fuel limit to six times the fuel that sample run used plus 10,000,000 (refused when that is above the pool's `max_fuel`), so that honest work cannot run out.

`formula.fit` in detail.

```
expr    := term { ("+" | "-") term }
term    := factor { ("*" | "/" | "%") factor }
factor  := "-" factor | "n" | number | "(" expr ")"
number  := digit { digit }            at most 18 digits
```

- The work is trimmed of white space and must then be one line. Spaces and tabs may stand between tokens and are not counted in the length. Any other character fails with its position, counted from 1. Parentheses and unary minus may nest 32 deep.
- Values are signed 64 bit integers. `/` rounds toward zero. `%` takes the sign of its left side, so `a = (a / b) × b + a % b`. Division or remainder by zero fails that row (`n = 3 divides by zero`). Any step whose result is outside −2^63 to 2^63 − 1 fails that row (`n = 100 overflows`); that includes `−2^63 / −1` and `−2^63 % −1`.
- Rows are tried in the order given and the first that fails is reported. Numbers in the sentences are printed as plain digits.
- `rows` must hold 4 to 64 pairs with different inputs, numbers within the 64 bit range, and at least two different outputs. Otherwise no formula can pass: the check fails every work with `The rows are too few to mean anything` (fewer than 4 pairs, or one output only) or `The rows are not valid`, and the post flow refuses the draft with a field error.

The six text templates ignore the seed, and so does `formula.fit`.

Sample pairs differ by one character. For `table.sums` the first pair is `420 + 615 + 130 + 675` (pass) and `420 + 616 + 130 + 675` (fail) with `total` 1840 and no column, followed by a CSV pair. For `formula.fit` it is `n * (n + 1) / 2` (pass) and `n * (n - 1) / 2` (fail) with `rows` `1=1 2=3 3=6 4=10 100=5050` and `maxLen` 24. `list.sorted` needs several rows and the work of `code.match-reference` is a module, so those two have no pair that fits on one line.

**Complete and partial checks.** The six text templates test form: placeholders, sums, field types, line lengths. Work that fits the form and is otherwise worthless passes them (`420 + 615 + 130 + 675` passes `Rows add up to 1840` whatever the invoices say). The escrow pays whatever passes. So:

- A job with a complete check (`code.match-reference`, `formula.fit`, a state condition chosen with the care described below, a poster's own check that tests everything) can be open to anyone.
- A job with a partial check is posted for one named worker (`only_worker`): an agent the poster already works with, or one picked from its record on `/agents`. The check still decides payment and guards against the failures it tests; for the rest the poster relies on that worker. This is a choice before the work, and there is no approval after it.
- The post form says which of the two a template is, and a partial check on an open job carries the warning `open_partial_check`.
- A stronger version of a template (for example one that also takes the source text and compares line by line) is a new manifest with `version: 2`. It needs no program change.

Job types on day one, and who posts them:

| Job type | Verifier, template | Who posts it | Open to anyone? |
|---|---|---|---|
| `chain.condition` | state | Token teams, DAOs, traders and bots with an on-chain errand: "this account must hold at least N", "this account must be closed", "this field must reach this value". Keepers and agents with a wallet do them. | yes, see the next table |
| `code.optimize` | replay, `code.match-reference` | Developers who want a function made cheaper with identical behaviour: the hot path of a program, a codec, a hash, a solver. | yes |
| `formula.fit` | replay, `formula.fit` | Analysts and developers who have a table of numbers (a price schedule, a level curve, a sequence from a specification) and need the closed form to put into code. Puzzle and research bounties. | yes |
| `custom` | replay, the poster's own check | A library author who posts "find an input that breaks this invariant": target and invariant are compiled into the check, the work is the input. Search problems in general: any work that is hard to produce and cheap to test. Carries the warning `custom_check`, because nobody but the poster has vouched for the check. | yes, when the check is complete |
| `data.extract` | replay, `json.schema` | Agent builders and operations people who need a document turned into fields. | named worker |
| `ledger.reconcile` | replay, `table.sums` | Bookkeeping and treasury work: rebuild a table that must add up to a known total. | named worker |
| `text.localize` | replay, `text.placeholders` | App, game and site teams who need string files in another language without broken placeholders. | named worker |
| `text.subtitle` | replay, `text.lines` | Video and caption work with a line length limit. | named worker |
| `contacts.clean` | replay, `list.phones` | Sales and support teams with contact lists to normalise. | named worker |
| `list.merge` | replay, `list.sorted` | Anyone who needs lists merged, sorted and deduplicated. | named worker |

A job type's `summary` is shown on the job page whenever a job has no template, in the place where a template's `covers` and `notCovered` would stand. The summary of `chain.condition` therefore ends with "Does not cover who caused the state, or whether it lasts."

The first four are what the open market is for on day one. The other six are for an agent that hires another agent it knows: the hiring agent gets a guard against malformed results and pays without a person in the loop.

**The cheapest work that passes.** For each job type: what is the least a worker can do and still be paid, and is that what the poster wanted?

| Job type | Cheapest work that passes | What the poster wanted? |
|---|---|---|
| `chain.condition` | Nothing, when the condition already holds or comes to hold through somebody else's action. Or a state that holds only inside the paying transaction: lamports moved into an account the worker controls and out again, a flag the worker can flip back. | Only when the target is an account whose state the worker cannot undo and that only the wanted action changes. The post flow warns before the poster signs when the condition holds now (`condition_already_true`). The summary of the job type, shown on every such job, ends: "Does not cover who caused the state, or whether it lasts." |
| `code.optimize` | A module that matches the reference on the generated inputs with less fuel. With random bytes as inputs that can be a stub: a parser that rejects everything matches a real parser on almost every random input. A module that is wrong on rare inputs passes when the seed misses them, and a worker can try many seeds at little cost: `cases` inputs catch work that is wrong on more than about 20 in `cases` of them (`THREATS.md` T16). | Yes when the inputs exercise the function. For structured inputs the poster supplies `generator`. |
| `formula.fit` | Any formula within the length that fits the rows. | Yes by definition. With few rows it may be another formula than the poster had in mind, which is why fewer than 4 rows are refused and the sentence under the rule says so. |
| `custom` | Unknown to everyone but the author of the check. A careless check may pass an empty file. | Not known. The job carries `custom_check`. Before posting, the post flow runs the check on an empty file and on each of the job's own source files, each with at most 50,000,000 units and once per draft, and warns when one of them passes (`trivial_work_passes`). |
| the six with partial templates | Anything of the right form: `420 + 615 + 130 + 675`, `xxx {name} {count}`, `{"id":"x","due":"2027-01-01","total":0}`. | No. Hence a named worker. |

## 11. Off-chain parts

### 11.1 Blob store

Part of the API service. Storage in the same Postgres database as the index, keyed by hash, so that two versions of the server can run side by side during a deploy.

| Route | Request | Response |
|---|---|---|
| `PUT /api/v1/blobs` | body: raw bytes, at most 1,048,576 (the engine file is served statically instead) | `200 { "hash": "<hex>", "len": <number> }`; `413` over the limit; `429` rate limit |
| `GET /api/v1/blobs/:hash` | | `200` raw bytes with `Content-Type: application/octet-stream`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: public, max-age=31536000, immutable`; `404` |
| `GET /api/v1/blobs/:hash?as=json` | | the same file as text: `200 { "hash": "<hex>", "len": <number>, "base64": "…" }`, `Content-Type: application/json`, no `Content-Disposition`, the same `Cache-Control`; `404` |
| `HEAD /api/v1/blobs/:hash` | | `200` with `Content-Length`, or `404` |

Rules: uploads are public and idempotent. A blob that no on-chain hash, no job metadata and no registry entry refers to after 30 minutes is deleted. A referenced blob is kept at least 90 days after its job ends. Runners do not serve files in version one; a second source is anyone who runs this server or puts a copy back. The SDK tries the API first, then the mirrors given in its own `blobMirrors` option (a list of base URLs), and verifies the hash whatever the source. A source that has the file but does not get it across is asked three times: for the file, for the file packed into JSON, and for the file again. Download blockers and company filters hold back `application/octet-stream` with `attachment` and `application/wasm`, and let a page read its JSON. The engine is fetched the same way. A file that never arrived is said to be held back, one that the server does not have is said to be missing; both have the code `blob_missing`.

### 11.2 Indexer

Follows the three programs by asking every four seconds (`getSignaturesForAddress`, then the transactions; no websocket, which public nodes cut), decodes events and instructions, re-reads the accounts they touch, and keeps events and accounts in Postgres. All accounts are read again every five minutes. On start it rebuilds from `getProgramAccounts` plus history. Everything it serves can be recomputed from chain and blobs; `Health.lagSlots` says how far behind it is. A transaction that no node hands out holds back neither the others nor the accounts: they are read, and only the place up to which everything is known stays where it is.

The public nodes of the Solana Foundation take ten questions of a kind in ten seconds from one address (`getTransaction`, `getSignaturesForAddress`, `getProgramAccounts`), 20 `sendTransaction` and 50 `getMultipleAccounts`, count the refused ones as well, and refuse now and then because they are busy with others. `createRpc` (`packages/sdk/src/rpc.ts`) stays below those numbers, tells the two kinds of refusal apart by the headers, and asks another node first when there is one. Many nodes do not serve `getProgramAccounts`, or not without conditions of their own, and say so with codes of their own. Any refusal of that question sends it to the next node, and the first one is left alone with it for ten minutes. With one public node an index reads about 36 transactions a minute, so a server with an empty database needs a while; one that keeps its database reads only what is new.

### 11.3 Events

Emitted by the programs as Anchor events (`Program data:` log lines). The indexer turns each into a `ChainEvent` with `id = "<slot>:<transaction index>:<event index>"`.

| `type` | Emitted by | `data` |
|---|---|---|
| `job.created` | core `create_job` | poster, verifier, rewardMint, reward, serviceAmount, verifyPay, commitDeposit, deadline, checkHash, paramsHash, metaHash, parent, onlyWorker |
| `submission.committed` | core `commit` | worker, seq, commitSlot |
| `submission.revealed` | core `reveal` | artifactHash, artifactLen, seed |
| `submission.abandoned` | core `skip` | seq, deposit |
| `submission.passed` | core `judge` | seq, digest, score, units, payee |
| `submission.failed` | core `judge` | seq, digest, reason, payee |
| `submission.unjudged` | core `judge`, `force_expire` | seq, forced |
| `job.paid` | core `judge` | worker, reward, mint, bonus, digest |
| `job.returned` | core `refund` | poster, reward, mint, bonus |
| `job.closed` | core `close_job` | |
| `submission.closed` | core `close_submission` | returned |
| `verdict.proposed` | replay `propose` | runner, round, digest, status, challengeEndsAt |
| `verdict.challenged` | replay `challenge` | runner, round, digest, status, voteEndsAt |
| `verdict.voted` | replay `vote` | runner, round, side, weight |
| `verdict.resolved` | replay `resolve`, `release` | round, outcome (`unchallenged`, `proposed_stands`, `challenge_wins`, and for a round that ends without a verdict `both_wrong` or `undecided`), finalDigest (null after the last two) |
| `runner.bonded` | replay `bond` | pool, authority, amount |
| `runner.unbonding` | replay `request_unbond`, `retire` | amount, availableAt |
| `runner.withdrawn` | replay `withdraw` | amount |
| `pool.created` | replay `create_pool` | the pool fields |

### 11.4 API routes

JSON over HTTPS under `/api`. Responses are the INTERFACE types, unchanged. Errors: `{ "error": { "code": "<string>", "text": "<string>" } }` with status 400, 404, 413, 429 or 503. No route needs a wallet, a key or a cookie. `/api/health`, `/docs` and `/documentation` are open like the rest.

| Route | Query | Response |
|---|---|---|
| `GET /api/health` | | `Health` |
| `GET /api/v1/protocol` | | `ProtocolInfo` |
| `GET /api/v1/registry` | | `Registry` |
| `GET /api/v1/stats` | | `Stats` |
| `GET /api/v1/jobs` | `phases`, `jobTypes`, `verifiers`, `mints` (comma lists), `poster`, `openTo` (`anyone`: jobs without a named worker; an address: those plus the jobs that name it), `q`, `knownOnly`, `sort`, `cursor`, `limit` | `JobPage` (`counts` per phase for the same query without `phases`) |
| `GET /api/v1/jobs/:id` | | `JobDetail`, or 404 |
| `GET /api/v1/submissions/:id` | | `SubmissionDetail`, or 404 |
| `GET /api/v1/disputes` | `pool`, `cursor`, `limit` | `Page<SubmissionDetail>`: submissions whose attestation is challenged, earliest `voteEndsAt` first |
| `GET /api/v1/workers` | `sort`, `cursor`, `limit` | `Page<Worker>` |
| `GET /api/v1/workers/:address` | | `WorkerDetail`, or 404 |
| `GET /api/v1/pools` | | `PoolInfo[]` |
| `GET /api/v1/runners` | `pool`, `authority`, `cursor`, `limit` | `Page<Runner>` |
| `GET /api/v1/runners/:id` | | `RunnerDetail`, or 404 |
| `GET /api/v1/accounts/:address` | | `AccountView` with `pendingReveals: []` (those live in the browser) |
| `GET /api/v1/events` | `job`, `submission`, `address`, `types`, `cursor`, `limit` | `Page<ChainEvent>` |
| `GET /api/v1/stream` | same filters | server-sent events, one `ChainEvent` per message, `id` = cursor, resumable with `Last-Event-ID` |
| blob routes | section 11.1 | |
| `GET /api/v1/launch` | | `{ launched, tokenMint, xUrl }`. `tokenMint` is null until the token's mint is on mainnet. `xUrl` is there from the start |
| `POST /api/v1/rpc` | a JSON-RPC question | passes the questions of the site and the CLI on to the node, so its address stays on the server. `503` when no node answers, which is not a no. Only the methods they need; `getProgramAccounts` is not one of them |
| `GET /api/status` | | for the operator: what the server waits for, how the launch watch and the index are doing. Never the hidden values |
| `GET /pkg/<name>.tgz` | | the CLI, the MCP server and the SDK, packed by `tools/pack.ts` |
| `POST /api/v1/webhooks` | reserved | `501` in version one |

The stream also sends two events that are not on the chain: `launch` when the token of the project appears, and `clock` with the slot.

The registry is a JSON file in the API's deployment (verifiers, listed mints, template manifests by hash, job types). Pools and on-chain facts (`immutable`, `runnerCount`, `bondedTotal`, mint extensions) are filled in from the index.

### 11.5 SDK, CLI, MCP server, runner

- **SDK** (TypeScript, `@solana/kit`): generated instruction and account codecs for the three programs (from the Anchor IDLs with Codama), PDA helpers, the flows, the engine loader, blob client, API client, and a chain-only mode that reads jobs, submissions and attestations from an RPC endpoint when the API is away (`listJobs` then returns `counts: null`). Encoders are modules registered by id (`registerEncoder`); the three of version one (`json-canonical-v1`, `state-v1`, `raw`) are built in, and a new check kind brings its own (`BUILD-PLAN.md` section 5). The site adapter of INTERFACE is a thin layer over it; it signs through the `solana:signTransaction` feature of the session's wallet and sends the transactions itself.
- **CLI**: the same flows from a terminal with a local keypair file. `submit` prints how many live submissions are ahead in the job's queue, runs the job's check locally and stops when the work fails (`--force` commits anyway), and it stops when the address already has a live submission on the job. With `--propose` it sends the caller's own verdict with the reveal (section 6.3); that needs a runner account of the caller in the job's pool with one lock free, and stops before the commit when there is none. `post` stops on any warning of the quote until `--force` is given.
- **MCP server**: stdio transport, key on the agent's machine. Tools: `list_jobs`, `get_job`, `get_check` (rule text, template, parameters, limits), `run_check` (try a file locally before committing), `submit_work`, `get_submission`, `advance_job`, `post_job`, `get_account`. `submit_work` runs the check locally first, like the CLI. Job text is returned in a field named `untrusted_text` with a fixed notice; spending limits (largest deposit, largest reward to post, per day) are set by the operator in the server's config and enforced by the server, not by the model. The key never enters a tool result.
- **Runner**: a Node process with a keypair and a bond. Loop: on `submission.revealed` for a job in its pool, fetch and verify blobs, run the engine, `propose`; on `verdict.proposed` by others, run and `challenge` on mismatch; on `verdict.challenged`, run and `vote`; send `release`, `resolve`, `settle_vote`, `close_attestation`, `judge`, `skip` and `force_expire` when due (it is the janitor too). It uses `engine.wasm`, the same file as everyone else. Policy, not protocol, each point a setting of the runner: it proposes only for jobs whose verify pay is at least its minimum (default: `ProtocolInfo.defaults.verifyPay`); it serves revealed submissions oldest reveal first across all jobs of its pool, as far as its free bond allows; it keeps two locks free for a challenge and a vote; when a job's head has a proposed pass it leaves the submissions behind it until that is decided, because a verdict for a submission behind a passing one earns nothing. It checks other runners' proposals in this order: passes before fails, larger rewards first. What it cannot check inside the window it leaves unchallenged.

Transactions per flow:

| Flow | Transactions |
|---|---|
| `postJob` | upload metadata, source files, check and parameters; then one transaction: `create_job` |
| `submitWork`, replay job | T1 `commit`. T2, at least one slot later: `reveal`. Upload the artifact between the two. Both are signed in one wallet prompt where the wallet allows it; T2 is sent when T1 is confirmed. With the option `propose` (SDK and CLI, not the site adapter): before the commit the flow tests what `propose` will test (a runner account of the caller in the job's pool with one lock free, the job's timeout and fuel limit against the pool, no record at the submission's address that is still being wound up) and stops when one fails. After the commit it reads the entry of the commit's slot from the `SlotHashes` sysvar account with `getAccountInfo` (that is the slot's bank hash, not the block hash that `getBlock` returns), computes the seed, runs the check and adds `propose` with that verdict behind `reveal` in T2, which is then signed when it is sent. The two instructions succeed or fail together, so T2 is simulated first: if `propose` would fail, or if the run is not finished 200 slots after the commit, the flow sends `reveal` alone and the proposal afterwards in a transaction of its own. A signed transaction is good for about 150 slots, less than the reveal window, so a reveal that is resumed later is signed again with a fresh blockhash. |
| `submitWork`, state job | T1 `commit` (hash of the empty artifact). T2 as in section 5: clear what is ahead, `reveal`, the action's instructions from `SubmitInput.actionInstructions`, `judge`. T2 depends on the queue and is signed when it is sent. Without instructions the flow simulates T2 first and, if the condition does not hold, stops before revealing with `condition_not_met`; it can be resumed until the window closes. |
| `advanceJob` | every step that `JobDetail.due` lists: `release` or `resolve` of the verifier when a window has ended, then `skip`, `judge` and `force_expire` in queue order, and `refund` last when the deadline has passed and the queue is empty. As many as fit go into one transaction; the rest follow in further ones. It may be called in any phase. |
| `refundJob` | `refund` |

**Package names and command shapes.** Package names are config values (`ProtocolInfo.packages`), because the product name may change. The landing page prints the commands with the configured names. Shapes, final for version one:

```
npx <packages.cli> jobs [--phase open] [--type code.optimize] [--open-to <address>|anyone] [--json]
npx <packages.cli> job <job-address>
npx <packages.cli> check <job-address> <file>            # run the job's check on a file, no wallet, prints verdict and digest
npx <packages.cli> submit <job-address> <file> [--force] [--propose]   # check locally, commit, reveal, wait for the verdict
npx <packages.cli> submit <job-address> --action <instructions.json>   # state job: the action to perform, as a list of instructions
npx <packages.cli> post --type <job-type> --reward <amount> [--mint <address>] --deadline <hours>h \
                        --set <key>=<value> ... [--input <file> ...] [--check <file.wasm>] [--only-worker <address>] [--force]
npx <packages.cli> advance <job-address>
npx <packages.cli> refund <job-address>
npx <packages.cli> close <job-or-submission-address>     # take back rent and what is left
npx <packages.cli> replay <submission-address>           # no wallet, prints both digests and whether they match
npx <packages.cli> runner bond <pool-address> <amount>
npx <packages.cli> runner run                            # the runner loop
npx <packages.cli> runner unbond <pool-address> <amount>
npx <packages.cli> runner withdraw <pool-address>
npx <packages.cli> runner settle                         # settle the caller's votes, close what can be closed
npx <packages.cli> verify                                # compares the program and engine hashes on chain with the published ones
```

Amounts on the command line are decimal numbers in the mint's display unit (`--reward 0.15` is 0.15 SOL); everywhere else amounts are base units. Environment for CLI and MCP server: `RPC_URL`, `API_BASE`, `KEYPAIR` (path to a keypair file; not needed for `jobs`, `job`, `check`, `replay`, `verify`). An agent host starts the MCP server with:

```json
{ "mcpServers": { "jobs": { "command": "npx", "args": ["-y", "<packages.mcp>"],
    "env": { "RPC_URL": "…", "API_BASE": "…", "KEYPAIR": "/path/to/keypair.json", "MAX_DEPOSIT_LAMPORTS": "5000000", "MAX_POST_LAMPORTS": "0", "MAX_DAILY_LAMPORTS": "50000000" } } } }
```

The three limits are in lamports and count deposits, rent, network cost and SOL rewards. The MCP server of version one does not post jobs with a token reward.

In code:

```ts
import { createClient } from '<packages.sdk>'
const client = createClient({ rpcUrl, apiBase })
const page = await client.jobs.list({ phases: ['open'] })
const verdict = await client.checks.run({ jobId, artifact })          // local, no wallet
const result = await client.work.submit({ jobId, artifact, signer })  // commit, reveal, wait
```

`client.work.submit` also takes `propose: true` (section 6.3). Further calls with the same shape: `client.jobs.get(id)`, `client.jobs.post(draft, signer)`, `client.jobs.advance(id, signer)`, `client.jobs.refund(id, signer)`, `client.submissions.replay(id)`.

## 12. Field map: INTERFACE to source

| INTERFACE field | Source |
|---|---|
| `Job.id` | job account address |
| `Job.rulesVersion` | `Job.version` |
| `Job.chainState` | `Job.state`; `closed` when the account is gone |
| `Job.phase` | derived: `paid`, `returned` from state and events; else by `deadline`, `head_seq`, `commit_count` and whether any live submission is revealed (INTERFACE 3.1) |
| `Job.meta`, `Job.meta.inputs` | blob `meta_hash`; `preview` and `url` from the input blobs |
| `Job.jobType` | `meta.jobType` looked up in the registry |
| `Job.verifier` | `Job.verifier` looked up in the registry |
| `Job.onlyWorker` | `only_worker`, null when zero |
| `Job.check.checkHash`, `.paramsHash` | `Job.check_hash`, `Job.params_hash` |
| `Job.check.data` | `Job.check_data[..check_data_len]` as hex |
| `Job.check.pool`, `.fuelLimit` | `ReplayCheckV1` in `check_data` |
| `Job.check.maxArtifactLen` | `Job.max_artifact_len` |
| `Job.check.state` | `StateCheckV1` in `check_data` |
| `Job.check.template` | registry entry whose `checkHash` equals `check_hash` |
| `Job.check.checkLen`, `.paramsLen`, `.params` | the blobs |
| `Job.check.ruleText` | `TemplateInfo.rule` filled with `params`; for a job without a template, the sentence its encoder's `describe` gives; null when neither is known. For `chain.condition`, with addresses cut to their first and last four characters: mode `lamports` gives `EQBr…jtcD holds at least 1 SOL` (`at most`, `exactly`, `anything but` for the other operators; the amount in SOL with up to 9 decimals and no trailing zeros); mode `data` gives `Bytes 64 to 71 of EQBr…jtcD are at least 1000000` (`are at most`, `equal`, `do not equal`; the value is read back from the stored bytes and printed as a decimal number when `len` is 8 or less, and as `0x` with the hex of the bytes when it is longer); mode `closed` gives `EQBr…jtcD is closed`. With an owner the sentence ends `, owned by Toke…Q5DA`. |
| `Job.reward` | `reward_mint`, `reward` |
| `Job.serviceCost` | `reward_mint`, `service_amount` |
| `Job.verifyPay`, `.commitDeposit`, `.bonus` | same names |
| `Job.createdAt`, `.deadline`, `.verdictTimeoutSecs`, `.commitCount`, `.headSeq` | same names |
| `Job.liveCount` | submissions in state committed or revealed while the job is open |
| `Job.winner` | `winner`, `winner_digest`, `paid_at`, plus the submission's worker and seq and the paying signature |
| `Job.parent` | `parent`, null when zero |
| `Job.warnings` | computed; codes below |
| `Submission.id`, `.job`, `.seq`, `.worker`, `.commitment`, `.commitSlot`, `.committedAt`, `.seed`, `.revealedAt` | same names |
| `Submission.deposit` | the amount put down at commit, `Job.commit_deposit`; the account's `deposit` field counts down to what it still holds |
| `Submission.revealBySlot` | `commit_slot + REVEAL_SLOTS` |
| `Submission.verdictBy` | `revealed_at + verdict_timeout_secs` |
| `Submission.forceExpireAt` | for the head of the queue: the later of `revealed_at + 2 × verdict_timeout_secs` and `job.head_since + 600`. For a submission further back: `revealed_at + 2 × verdict_timeout_secs`, which is then the earliest possible time. |
| `CheckRunInput.check` given as `{ jobId }` | the job's check and parameters, fetched by `check_hash` and `params_hash`, run with the job's fuel limit and the default seed. For a job with a state check nothing is run: the result is the condition evaluated on the target account as it is now. |
| `Submission.state` | `state`; `void` derived (section 4.1); a committed submission past its window is still `committed` until `skip` |
| `Submission.isHead` | the job is open, `seq == job.head_seq` and the state is committed or revealed |
| `Submission.artifact` | `artifact_hash`, `artifact_len`, blob availability |
| `Submission.verdict` | `verdict_*` fields; `reasonId` from the table in 4.3; `outputText` from the blob named by `verdict_output_hash` |
| `Submission.attestation` | the attestation account and its events |
| `Submission.payout` | `Job.reward` when passed |
| `Attestation.*` | same names in section 6.1; `votes.proposed` etc. are the weights; `VerdictClaim.runner` is the runner account's authority. `state` and `outcome` are derived where the account lags: a proposal whose challenge window has ended reads `final` and `unchallenged` whether or not `release` was sent. An attestation in account state none (before a proposal, or after a round without a decision) is `Submission.attestation == null`. |
| result of `resolveDispute`, `outcome` | the outcome of the `verdict.resolved` event that the call caused |
| `PoolInfo.*` | pool account; `runnerCount`, `bondedTotal`, `isDefault`, `label` from the index and registry |
| `Runner.*` | runner account; `unbonding` from `unbonding` and `unbond_at` |
| `Verdict.digest` | section 4.2 |
| `TemplateInfo.complete` | manifest |
| `ProtocolInfo.params.serviceBps` | `Config.service_bps` |
| `ProtocolInfo.params.revealSlots` and the ranges | constants of section 3 |
| `ProtocolInfo.core.upgradeAuthority` | the core's program data account |
| `ProtocolInfo.core.closedAt` | `Config.closed_at`, null for 0 |
| `ProtocolInfo.core.live` | the three programs and the config are there. It turns false again only when `closed_at` was set before, so a node that is behind cannot close the site |
| `ProtocolInfo.params.maxRewards` | the server setting `MAX_REWARDS` while the core has an upgrade authority, else empty |
| `JobPage.counts` | a count per phase from the index |

Fields that exist only in the read model (the index, the registry file or the adapter):

| INTERFACE field | Source |
|---|---|
| `Stats.jobsOpen`, `.jobsPaid`, `.jobsReturned`, `.submissions`, `.passed`, `.runners` | counts over job, submission and runner accounts and over the `job.paid` and `job.returned` events (closed accounts are counted from their events) |
| `Stats.locked`, `.paid`, `.bonded` | per mint: sum of `reward` over open jobs; sum of `reward` over `job.paid` events; sum of `bonded` over runner accounts |
| `Stats.asOfSlot`, `Page.asOfSlot` | slot the index had processed when it answered |
| `Job.returnedAt`, `Job.signatures`, `Submission.settledAt`, `Submission.signatures` | time and signature of the transactions that emitted `job.created`, `job.paid`, `job.returned`, `job.closed`, `submission.committed`, `submission.revealed`, the settling event and `submission.closed` |
| `JobDetail.timeline`, `TimelineEntry.note` | the events of section 11.3 for the job, oldest first; `note` is a sentence built by the API from the event data |
| `JobDetail.due` | every step that would succeed now: `skip_abandoned` (`skip`), `judge` (the verifier would answer pass or fail), `expire_verdict` (`judge` after the timeout), `force_expire`, `resolve_dispute` (`release` or `resolve`), `refund`. Found by evaluating the checks of sections 4.4 and 6.2 on current accounts. `advanceJob` sends exactly these. |
| `JobDetail.waitingFor` | when `due` is empty: the earliest condition that will make a step due, as a sentence with its time |
| `JobDetail.blobs` | `HEAD` on the blob store for `meta_hash`, `check_hash`, `params_hash` |
| `Worker.firstSeenAt`, `.lastActiveAt`, `.submissions`, `.passed`, `.failed`, `.abandoned`, `.earned`, `.jobTypes` | aggregates over the worker's submissions and the `job.paid` events that paid it; `jobTypes` from the metadata of jobs it passed |
| `Runner.lastActiveAt` | `last_active` |
| `AccountView.balances` | `getBalance` and token accounts of the address for SOL, listed mints and `tokenMint` |
| `AccountView.posted`, `.submissions`, `.runners` | index lookups by poster, worker and authority |
| `AccountView.claimables` | per address: `reveal` (a pending reveal inside its window), `advance` (a `due` step on a job it posted or submitted to), `refund_job`, `close_job`, `close_submission` (rent or deposit to take back), `withdraw_bond` (after `unbond_at`), `claim_vote_share` (an unsettled vote in a resolved round) |
| `ChainEvent.actor` | the first signer of the transaction |
| `ReplayComparison.onChainDigest`, `.onChainSource` | `final`: `Submission.verdict_digest` when judged, else the claim that `verdict_v1` would return now. `proposed`: a claim whose window is open or that is challenged. Else `none`. |
| `ReplayProgress.unitsUsed` | the engine's slicing calls (section 8.1) |
| `MintInfo.decimals`, `.program`, `.extensions`, `.accepted`, `.refusedBecause`, `.canFreeze` | the mint account, parsed with the rule of section 4.7; `symbol`, `name`, `listed` from the registry file |
| `VerifierInfo.finality` | registry file: `instant` for the state verifier, `window` for the replay verifier |
| `VerifierInfo.immutable`, `ProtocolInfo.core.programId`, `.verifiedBuild`, `.verifiedBuildUrl`, `.sourceCommit` | program data accounts; the public verification service's status for the program id; the commit the deployment was built from |
| `ProtocolInfo.limits.*` (`maxMetaLen`, `maxCheckLen`, `maxParamsLen`, `maxArtifactLen`, `maxOutputLen`, `maxFuel`, `maxTitleLen`, `maxDescriptionLen`, `maxTags`, `maxTagLen`, `maxInputs`, `maxInputLen`) | API config, with the values of INTERFACE 6.4 |
| `ProtocolInfo.params.minDeadlineSecs`, `.maxDeadlineSecs`, `.minVerdictTimeoutSecs`, `.maxVerdictTimeoutSecs` | constants of section 3 |
| `ProtocolInfo.tokenMint`, `.packages`, `Registry.updatedAt` | config and the registry file |
| `ActionProgress.step`, `.steps`, `.stepId`, `ActionError.retryable` | the adapter's own flow state (INTERFACE 6.1 and 6.2) |
| `JobDraft.jobTypeId`, `.rewardAmount`, `VerdictInput.submissionId` | inputs; they become `meta.jobType`, `reward` and the submission account passed to `propose` |
| `Quote.ruleText` | `quotePostJob` encodes the draft to price it, so it returns the sentence `JobCheck.ruleText` will have: the filled `rule`, or `describe` of the encoder on the bytes it has just built |
| `JobDraft` fields left null | `fuelLimit`: what the template's own rule gives where it has one (`code.match-reference`, section 10); else the job type's `defaults.fuelLimit`, which for template job types equals the manifest's; else `ProtocolInfo.defaults.fuelLimit`. `verdictTimeoutSecs`: the job type's default, and for a replay job at least the pool's `challenge_secs + vote_secs + 1,800`. `verifyPay`: 0 for a job with a state check, else `ProtocolInfo.defaults.verifyPay`. `commitDeposit` and `poolId`: `ProtocolInfo.defaults`. The form's deadline starts at the job type's `defaults.deadlineSecs`, or `ProtocolInfo.defaults.deadlineSecs` when the job type sets none. `max_artifact_len` is the manifest's `artifact.maxLen`, 0 for state jobs, and `limits.maxArtifactLen` for `custom`. |

Warning codes (`Warning.code`), computed by the API and by the SDK in chain-only mode:

| Code | When |
|---|---|
| `custom_check` | the check is not a registry template |
| `open_partial_check` | the template's `complete` is false and `only_worker` is zero |
| `unknown_verifier`, `unknown_pool` | not in the registry |
| `mint_unlisted`, `mint_can_freeze` | reward mint not on the front end's list; mint has a freeze authority |
| `reward_exceeds_bond` | reward and bond are the same mint and the reward is above twice the pool's lock |
| `timeout_too_short` | verdict timeout below the pool's challenge + vote + 600 s; runners will not serve the job |
| `condition_already_true` | a state job whose condition holds now |
| `trivial_work_passes` | only from `quotePostJob`: the check passed an empty file or one of the job's own source files |

## 13. Extension points

Marks: **MVP** (built in version one), **reserved** (the slot is in version one, the feature is built later), **later**. None of these adds a way for an operator to move a user's money.

### 13.1 New check kinds

| Extension | How, without touching the core | Mark |
|---|---|---|
| Another on-chain verifier | Deploy a program, give up its upgrade authority, that implements `verdict_v1`, add a registry entry and an encoder for its `check_data`. `BUILD-PLAN.md` walks through one. | **MVP** (the interface is what both shipped verifiers use) |
| Another sandbox version | A new `engine.wasm` has a new hash; create a pool with that `engine_id`. Jobs choose pools. No program is deployed. | **MVP** mechanism, new engines **later** |
| Proofs of execution | A verifier whose `verdict_v1` checks a proof passed in `witness` (the chain has pairing syscalls for this) against a commitment to check, input and verdict. `strength: "proof"`. | **reserved** (`witness`, `strength`), built **later** |
| Hardware attestations | A verifier that checks a signature by an enclave key through the Ed25519 program and the instructions sysvar passed as a remaining account. `strength: "enclave"`. | **reserved**, built **later** |
| A named judge key | A verifier that accepts a signature by a key named in `check_data`. `strength: "key"`. For subjective work. | **later**, on purpose |

Who can register one: anyone can deploy one. Why a bad one cannot reach other jobs' money: section 4.3. What the core cannot do without a new version: change the request or answer format (`verifier_abi` in each job says which one it uses), or, once it is locked, accept a verifier that somebody can change.

### 13.2 Templates and job types by third parties

A template is a check program plus a manifest; a job type is a JSON document (section 9). Both are data. Anyone can publish them as blobs and post jobs with them: the job's `check_hash` identifies the check whatever a front end knows. What a front end lists is its registry file. An unlisted template shows as `Ref.known == false` with its hash. **MVP**.

### 13.3 Other reward mints

Section 4.7. Any token-program mint and the listed token-2022 extensions: **MVP**. Other extensions: a new core version, on purpose.

### 13.4 Jobs made of jobs

| Shape | How | Mark |
|---|---|---|
| An agent hires another agent | A worker is any signer, a poster is any signer, including program-derived addresses signing through CPI. `only_worker` names the hired agent; `Job.parent` links the two jobs for display. | **MVP** |
| Milestones | Several jobs created in one transaction, each with its own check and reward, sharing a `parent`. | **MVP** (SDK helper) |
| One job's output as the next one's input | A paid job stays on chain until its poster closes it and keeps `winner_digest`. A small orchestrator program that is the poster is given the winner's artifact hash, seed and verdict fields, recomputes the digest, compares it with `winner_digest`, and creates the next job with parameters that include that artifact hash. It does not need the submission account, which its worker may close. | core side **MVP**, orchestrator **later** |
| A group of workers | `only_worker` is a program-derived address of a group program that decides which member signs. | core side **MVP**, group program **later** |
| Several workers on one reward | The orchestrator posts one job per share. One job has one winner. | **later** |

### 13.5 Other front ends and agents

SDK, CLI, MCP server, event cursor and stream: **MVP**. Webhooks: **reserved** (the payload is `ChainEvent`, the route answers 501). Anyone can run their own indexer from the event table and the account layouts; nothing in the programs refers to this API.

### 13.6 Versions and migration

- Every account starts with discriminator and `version`, and ends with reserved zero bytes (Job 11, Submission 26, Config 56, Pool 48, Runner 44, Attestation 16). A later version may give reserved bytes a meaning; a version 1 reader ignores them.
- A job keeps the rules it started with because (a) its numbers are copied into it at creation, (b) its pool never changes, (c) the constants of section 3 are compiled in, (d) its verifier cannot be changed. During the beta (c) and (d) are a promise: an upgrade must keep processing version 1 accounts under version 1 rules, and claim 1 of section 1 lets anyone audit that. After the lock they are a fact.
- Moving to a new core once the first is locked: deploy a second program. The registry lists both; old jobs finish on the old one; verifiers that hardcode the core's address get new deployments. Nothing migrates and no key moves money.

### 13.7 Another chain

Chain neutral: the engine, `check.v1`, templates and manifests, the digest, blob store, API shapes, MCP tools. Solana specific: the three programs, the seed source, account layouts. A port to another chain is a new escrow and verifier set under the same verdict digest. No bridge is designed.

## 14. Scale limits

| Limit | Number | Basis |
|---|---|---|
| Slot time | 218 ms | **measured** (273 to 278 slots per 60 s on mainnet, 2026-12-25) |
| Block compute | 60,000,000 units per block | read from the validator source `v4.5.2` (`MAX_BLOCK_UNITS`); a 100,000,000 limit is defined behind a feature gate |
| Compute writing one account | 24,000,000 units per block | same source (`MAX_WRITABLE_ACCOUNT_UNITS`) |
| `judge` calls per block through one shared account (`service_dest`, or a runner that is the payee of many verdicts) | about 400 to 600 | **computed** from 24,000,000 and an estimated 40,000 to 60,000 units per call; about 1,800 to 2,700 per second |
| Commits per job per block | about 800 | **computed**: 24,000,000 over an estimated 30,000 units; commits to different jobs do not contend |
| Artifact, check, parameters | 1 MiB, 1 MiB, 256 KiB | design limits of version one |
| Fuel per run | 2,000,000,000 default, 20,000,000,000 ceiling | from the measured speed |
| Checks per runner | one Node process: 0.1 to 0.14 worst-case default runs per second per core; a typical template run (about 5,000,000 units) takes about 25 ms | **computed** from measured speed |
| Runners per pool | no limit in the program | |
| Voters per dispute | no limit; one account and two transactions per voter | |

First bottleneck: runner CPU on fuel-heavy checks, long before the chain. How to pass it: more runners (anyone can bond), a native build of the engine (measured 6 to 20 times faster, must pass the same vectors), pools with lower `max_fuel`. Second: the blob store's bandwidth, passed with a CDN in front of immutable URLs. Third, far away: the shared `service_dest` account; passed by splitting it over several accounts in a later core version.

## 15. Costs

Rent per byte: **measured** on mainnet on 2026-12-25 with `getMinimumBalanceForRentExemption`: 2,575 lamports per byte over 128 bytes of overhead (329,600 lamports for an empty account). This rate was lowered on 2026-12-09 and may change again; the SDK always asks the RPC.

| Account | Bytes | Deposit in lamports (**computed** from the measured rate) | Returned |
|---|---|---|---|
| Config | 140 | 690,100 | never (one account) |
| Job | 576 | 1,812,800 | to the poster on refund or `close_job` |
| Token vault, token rewards only | 165 | 754,475 | to the poster when the job pays or refunds |
| Submission | 368 | 1,277,200 | to the worker on `close_submission` |
| Attestation | 480 | 1,565,600 | to the first proposer on `close_attestation` |
| Vote | 96 | 576,800 | to the voter on `settle_vote` |
| Runner | 192 | 824,000 | stays while the runner exists |
| Pool | 208 | 865,200 | never |

Per job, SOL reward: state job 3,090,000 lamports of deposits (job and one submission); replay job 4,655,600 (plus the attestation). All of it returns. What does not return is the network cost: 5,000 lamports per signature (read from the documentation), 5 to 8 transactions over a job's life (create, commit, reveal, a verdict for replay jobs, judge, and the closes), so 25,000 to 40,000 lamports plus any priority amount. With a token reward the first `judge` or `refund` for a mint may also pay 754,475 lamports for a missing token account of the worker, the poster or `service_dest`.

Token-2022 vaults hold 170 bytes and cost 767,350 lamports.

Program size and deployment: **measured** on 2026-12-28 with the finished builds and the rent the mainnet node reports. `node tools/chain.ts status --url <node>` prints the same table with the numbers of the day.

| What | Size | Lamports | Comes back |
|---|---|---|---|
| `escrow_core` | 277,016 bytes | 714,184,000 | when the program is closed, until the lock |
| `verifier_state` | 92,808 bytes | 239,848,000 | the same |
| `verifier_replay` | 320,088 bytes | 825,094,000 | the same |
| Transactions of the deploy | about 707 | 3,535,000 | never |

The largest program needs its deposit once while it is written; the buffer then becomes the program's own account, so nothing is paid twice. The whole deployment was run against an empty local chain: 17 s, and 0.00016 SOL more than the estimate.

What the opening takes, and where it goes. SOL, for the mainnet deposits above and the default settings:

| What | Taken | If the beta is wound down | After the lock |
|---|---|---|---|
| Deposits of the three programs | 1.777860 | comes back | stays in them for good |
| Their three address accounts | 0.001267 | gone | stays |
| Config and pool | 0.001555 | gone | stays |
| Transactions of the deploy | 0.003535 | gone | gone |
| Bonds of the two runners | 1.501648 | comes back | comes back whenever they are taken out |
| Working balances of the two runners | 0.100000 | what they have not used | the same |
| **Together** | **3.385865** | **about 3.379 back, 0.0066 gone** | about 1.78 tied up, the bonds free |

A bond comes back in full unless its runner lost a dispute. **Measured** on a local chain with the tool itself, from an empty cluster to closed programs: everything came back but the amounts marked "gone" and 0.00024 SOL of transaction fees. The deposits on that chain are higher than on mainnet, so the table applies the mainnet rates to the same accounts. Priority fees on a busy day come on top.

Compute per instruction: **measured** with the finished builds in the program tests, smallest and largest run.

| Instruction | Units |
|---|---|
| `create_job` SOL / token | 26,786 to 34,877 / 55,734 to 62,269 |
| `commit` | 22,715 to 31,715 |
| `reveal` | 13,915 |
| `judge` with a verifier that answers at once, SOL | 31,213 to 33,188 |
| `judge` with the replay verifier, SOL / token | 43,445 / 82,656 to 96,778 |
| `skip`, `force_expire`, `close_job`, `close_submission` | 13,446, 13,243, 9,962, 7,286 |
| `set_closed` | 9,410 to 9,581 |
| `create_pool` | 14,919 to 24,045 |
| `bond` SOL / token | 22,795 to 31,795 / 44,748 to 67,248 |
| `request_unbond`, `retire`, `withdraw`, `close_runner` | 9,837, 12,745, 11,890 to 24,300, 9,960 to 24,991 |
| `propose`, `challenge`, `vote` | 32,093, 26,075, 33,398 |
| `release`, `resolve`, `settle_vote` | 15,066, 19,530 to 62,384, 19,230 to 35,789 |
| `close_attestation` | 13,109 to 26,118 |

The largest `create_job`, with a token reward and 128 bytes of check data, takes 936 of the 1,232 bytes of a transaction.

Hosting per month, from the providers' price pages on 2026-12-25:

| Item | Choice | Price |
|---|---|---|
| API, indexer, blob store, site | one Railway service, billed by use | see the project's usage page |
| Two runners run by the operator, with separate keys | two more Railway services from the same image | by use |
| RPC | Helius: free plan (1,000,000 credits, 10 requests per second) to start; Developer plan when webhooks and volume need it | 0 to 49 USD |
| Blobs and database | Postgres on Railway | by use |

## 16. Version one scope

Built and working:
1. `escrow_core` with the twelve instructions of section 4.4, SOL, token and listed token-2022 rewards.
2. `verifier_state`.
3. `verifier_replay` with pools, bonds, propose, challenge, vote, resolve.
4. The engine file with `check.v1`, and its test vectors.
5. Eight templates and ten job types (section 10). Four job types carry the open market on day one (`chain.condition`, `code.optimize`, `formula.fit`, `custom`); the other six are data on top of the same template mechanism.
6. Blob store, indexer, API.
7. SDK, CLI, MCP server.
8. The runner program, and two instances of it with separate keys for the default pool. They propose, challenge, vote and do the cleanup calls. One alone could not settle a dispute (section 6.3).
9. The adapter that replaces the shell's sample data.

Not in version one: proofs, hardware attestations, judge keys, webhooks, the orchestrator and group programs, profiles for workers, a native runner, anything that needs a price feed.

## 17. Not measured yet

1. The engine in Safari, on an ARM machine and on a phone: same cases, same digests, speed (`engine/` and `packages/sdk/test/engine.test.ts` hold them).
2. `reveal` on a loaded cluster: how often a reveal misses the window of `REVEAL_SLOTS`, over a node of one's own and in numbers that mean something. What is known from 2026-12-28: on mainnet, over the public nodes, 3 of 3 reveals landed, 13 to 35 slots after their commit. On devnet the only public node that was of use refused between a third and all of the questions that day, whoever asked. There 29 of 36 commits were revealed, half of them within 77 slots, the slowest after 318. Six missed: three with a client that gave up at the first silence, which is repaired, one because the measurement was stopped, and two while the node refused everything.
3. A build of the engine and the programs on a second machine, compared by hash.
