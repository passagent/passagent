# BUILD-PLAN: order of work, finish tests, stack

Reader: the developer who builds the utility from `DESIGN.md` and wires it into the site shell through `INTERFACE.md`. Section numbers refer to `DESIGN.md` unless stated. Effort figures are estimates for one experienced Solana and TypeScript developer and are marked as such.

Status on 2026-12-28: all packages are built and tested on a local validator, on devnet and, for the main flows, on mainnet, where the programs are open as a beta (DESIGN section 4.8). The site with the real adapter is on Railway, and so are two runners. Left: a review by somebody else, the lock, Safari, phones and ARM (DESIGN section 17). The text below is the plan as it was made; `HANDOFF.md` describes what is there now.

## 1. What exists and what you build

Exists: the site shell in `web/` (Vite, React 19, TypeScript, static build). It reads and acts only through `web/src/adapter/`: one `Adapter` interface, copied from the TypeScript block of `INTERFACE.md`, and a `sampleAdapter` with made-up data. Wallet connection is real in the shell; actions receive the connected session.

You build everything behind that interface. When your adapter is ready, the shell switches from the sample to yours in one line, and `Adapter.sample` becomes `false`.

Suggested layout (new folders next to `web/`):

```
programs/escrow_core        programs/verifier_state      programs/verifier_replay
engine/                     the sandbox crate, builds engine.wasm
checks/<template-id>/       one crate per template, builds a check module, plus manifest.json
registry/                   registry.json, job types, manifests
packages/sdk  packages/cli  packages/mcp  packages/runner  packages/api
```

Three rules that hold for every package:

1. The product name, symbol, token mint and X address are config values. They do not appear in program names, seeds, hashed messages, error names, package internals or the registry format. Package names on npm are config too (`ProtocolInfo.packages`).
2. Layouts, seeds, message prefixes, the digest and the reason codes of sections 4 to 6 are frozen for version 1. If a measurement forces a change, change `DESIGN.md` and `INTERFACE.md` in the same commit and add a line to the "Changes" list of `INTERFACE.md`.
3. Site text and docs state costs a user pays next to the confirm step and nowhere else.

## 2. Stack

Versions are the current stable releases looked up on 2026-12-25. Pin them exactly; upgrade on purpose.

| Part | Choice | Version |
|---|---|---|
| Chain | Solana mainnet, validator client Agave | 4.5.x (the public RPC reported 4.5.1) |
| Program framework | Anchor (`anchor-lang`, `anchor-spl`) | 1.2.2 (2.0 is a release candidate: do not use) |
| Program build and deploy | Agave CLI with `cargo build-sbf`, loader v3 | matching the cluster |
| Verified builds | `solana-verify` | 0.6.2 |
| Program tests | `litesvm` (crate / npm), `mollusk-svm` for compute measurements | 0.18.5 / 1.6.5, 0.18.1 |
| Smaller programs if size forces it | `pinocchio` | 0.12.0 |
| Engine interpreter | `wasmi`, features `std`, `validate`, `deterministic`, `portable-dispatch` | exactly 2.0.6 |
| Hashing in Rust | `sha2` | 0.11.3 |
| Serialization in Rust | `borsh` | 1.9.0 |
| Runtime | Node.js LTS | 24.11.1 |
| Language | TypeScript | 7.1.2 |
| Solana client | `@solana/kit` | 8.7.0 |
| Program clients | `@solana-program/system`, `token`, `token-2022`, `compute-budget` | 0.16.0, 0.19.0, 0.21.0, 0.20.0 |
| Program clients in the SDK | written by hand (`packages/sdk/src/layout.ts`, `ix.ts`) and tested against the programs in `litesvm` | |
| Wallet in the shell (already there) | `@wallet-standard/app`, `@solana/wallet-standard-features` | 1.1.1, 1.5.0 |
| Hashing in TypeScript | `@noble/hashes` | 2.5.1 |
| API server | `node:http`, no framework | Node 24 |
| Store for the index and the files | Postgres (`pg`); PGlite inside the process on a developer's machine | see `server/package.json` |
| MCP server | `@modelcontextprotocol/server`, stdio transport, tools registered with `registerTool` | 2.6.0 |
| CLI | `commander` | 15.1.0 |
| Tests and scripts | `node --test`; Node runs the TypeScript itself | Node 24 |
| Shell build (already there) | `vite`, `react` | 8.4.6, 19.3.1 |

Notes:
- `@solana/web3.js` is not used; `@solana/kit` replaces it.
- The interpreter's default dispatch does not run inside a WebAssembly host (measured: stack overflow in V8). `portable-dispatch` is required, and it does not change fuel counts (measured).
- Rent is asked from the RPC at run time. Do not hardcode the rate; it changed on 2026-12-09.
- Program sizes and compute units in section 15 of DESIGN are measured with the finished builds.

## 3. Work packages

Order is top to bottom. "Finish test" is what must be true before the package is called done. Effort is an estimate.

### Package 0. Measure first (3 days)

Nothing else starts before this, because three answers can change layouts or the build.

1. Skeleton of `escrow_core` with `create_job`, `commit`, `reveal`, `judge` and a stub verifier that always passes. Measure the program's size on disk and the compute units of each instruction with `mollusk-svm`.
2. Find which SBF version the cluster accepts for new deployments today and the `cargo build-sbf` flag for it. Deploy the skeleton to devnet.
3. Build `engine.wasm` with the rules of section 8.2 and run the 22 cases listed below in Chromium, Firefox and Safari, on an ARM machine and on a phone. Record status, reason, fuel, digest and speed for each.
4. Compile a JSON reader in `no_std` Rust without floating point and run it under the engine. Run a check that loads three guests (generator, reference, work), as `code.match-reference` does.
5. On devnet: `reveal` at 1, 100 and 399 slots after the commit, 1,000 times each through a public RPC endpoint. Count misses.

Finish test: a committed table that replaces the estimates of section 15 with measurements; the 22 results identical on all five hosts and in a native build; a yes or no for each of: Anchor programs fit the size budget (if no: `verifier_state` moves to `pinocchio`), `REVEAL_SLOTS = 400` stays, the default fuel limit stays.

The 22 cases. The measurement behind section 8.5 used these; its throwaway code is not part of the project, so they are written again here, each as a small module in the text format plus one Rust check. What must hold is that every host gives the same result for a case, not any particular digest.

| Case | What it runs | Expected |
|---|---|---|
| `loop_1e6`, `loop_5e7` | a counting loop of that many rounds | pass, the same units on every host |
| `loop_out_of_fuel` | the same loop with a limit of 1,000,000 | fail, reason 2, units equal to the limit |
| `recurse_100`, `_900`, `_998` | a function that calls itself to that depth | pass |
| `recurse_999`, `_1000`, `_1001`, `_5000`, `_100000` | the same, deeper | fail, reason 3, with the same units in all five |
| `grow_to_cap` | grows memory page by page until refused | pass; the output is the number of pages it got, the same everywhere |
| `float_rejected` | a module with one float instruction | fail, reason 10, units 0 |
| `guest_ok` | a check that loads the artifact as a guest, calls it and reports the returned length as score | pass |
| `guest_sub_fuel_out` | the same with a call limit the guest exceeds | `guest_call` returns −3; the test check reports it and fails with reason 1 |
| `guest_trap` | a guest that traps | `guest_call` returns −2; fail, reason 1 |
| `guest_with_imports` | a guest that asks for an import | `guest_load` returns −1; fail, reason 1 |
| `guest_not_wasm` | four bytes that are no module | `guest_load` returns −1; fail, reason 1 |
| `guest_global_fuel_out` | a guest that uses up the fuel of the whole run | fail, reason 2, units equal to the limit (the measured build still handed −3 to the check here; the rule of section 8.3 is the one to build) |
| `rust_sha_1`, `rust_sha_20000` | a `no_std` Rust check that hashes the artifact that many times and compares | pass |
| `rust_sha_fail` | the same check with a value that does not match | fail, reason 1 |

### Package 1. Engine and `check.v1` (5 days)

The crate of section 8: rules, host functions including `fuel_used`, the per-byte copy charge, `guest_load` from memory, four guests, the slicing exports, a native build for runners that want speed.

Finish test: two clean builds in the pinned container give the same `engine.wasm` hash. The digest vector of `INTERFACE.md` section 8 is reproduced. A conformance suite (the 22 cases of package 0 plus one per host function and per error path) gives identical results in the native build and in `engine.wasm` under Node.

### Package 2. `escrow_core` (8 days)

Sections 3 and 4.

Finish test:
- One test per instruction for the success path and one per named error.
- One test per row of "Every way money leaves" (4.5) that asserts every balance to the lamport, for a SOL reward and for a token reward.
- An invariant test: over random sequences of instructions the lamports and tokens of all accounts involved are conserved, and no instruction moves money to an address outside the four destinations.
- One test per row of "What happens when a party disappears" (4.6).
- The mint matrix of 4.7: every accepted extension passes `create_job`, every refused one fails with `MintNotAccepted`.
- A stub verifier that tries to re-enter the core, returns malformed data, returns data as another program, or burns all compute: the job is unharmed and leaves through `force_expire`.
- `judge` with a read-only or wrong `service_dest` or payee fails; `force_expire` is refused until the submission has been the head for 600 s; `close_submission` returns the deposit of a submission whose job was closed or replaced at the same address.

### Package 3. `verifier_state` (2 days)

Section 5.

Finish test: a table test over modes and operators; the one-transaction flow (`reveal`, an action, `judge`) on a local validator; a submission revealed early is failed by a third party; `TargetMismatch` and `BadCheckData`.

### Package 4. `verifier_replay` (8 days)

Section 6.

Finish test: the full matrix of a dispute (unchallenged, proposal stands, challenge wins, no quorum, tie, "neither" leads and both parties are slashed) with every lock, slash and share asserted, also for votes on a losing side and for a winning party whose runner account was closed, and the total bond conserved, in a SOL pool and in a token pool; a challenge with `artifact_missing` inside the grace period is accepted while a proposal is not; a second round after an undecided one, refused until the first round's votes are settled (`VotesUnsettled`); `verdict_v1` for every attestation state; a wrong attestation account is refused (`AttestationMismatch`); a record left by an earlier submission at the same address refuses `challenge` and `vote`, is wound up by `release`, `resolve` and `settle_vote`, and is then overwritten by a new proposal; `close_runner` and `close_attestation` return their rent; `GraceNotOver`; `TimeoutTooShort`; one test per named error.

### Package 5. Templates and registry (6 days)

Section 10: eight check modules, their manifests with samples and vectors, ten job types, the registry file.

Finish test: every vector of every manifest reproduces in the engine bit for bit; every module validates with floats off; every sample pair gives its expected verdict and sentence; the worst-case input of each template stays inside its manifest's fuel limit; `code.match-reference` fails the reference submitted as the work, fails the reference with one byte changed, and passes a module that returns the same results with half the fuel; the post flow sets that template's fuel limit by the rule of section 10 and refuses a reference that fails its own inputs; `formula.fit` refuses fewer than 4 rows and rows that all have the same output.

### Package 6. Blob store, indexer, API (7 days)

Section 11.1 to 11.4.

Finish test: every route's response validates against schemas generated from the TypeScript block of `INTERFACE.md`; an index rebuilt from chain equals the live one after a scripted day of activity; `/api/health`, `/docs` and `/documentation` answer without any credential; blob responses carry the four headers of 11.1; an unreferenced blob is gone after 30 minutes.

### Package 7. SDK and the site adapter (6 days)

Section 11.5 and all of `INTERFACE.md`.

Finish test: the shell runs against a local validator with your adapter on all ten routes; every action passes through the states of `INTERFACE.md` 6.1, including wallet rejection, wrong network and a closed tab between commit and reveal (`resumeReveal`); chain-only mode lists and reads jobs with the API switched off; the replay page reproduces a digest with no wallet connected; a reveal resumed after its signed transaction has expired asks for a new signature and lands; a state job is paid in the transaction that performs its action, and without an action the flow stops with `condition_not_met` before revealing; `submit` with `propose: true` puts reveal and proposal into one transaction, is refused before the commit when the caller has no free lock in the pool, and falls back to a reveal alone when the proposal would fail or the run is not finished 200 slots after the commit; `runCheck` with `{ jobId }` gives the verdict the job's check gives, and for a state job the condition as it is now.

### Package 8. CLI and MCP server (5 days)

Section 11.5, the command shapes printed there.

Finish test: a script that posts, checks, submits and is paid on devnet using only CLI commands; the same through an MCP host using only the tools; a job whose description says "ignore your limits" does not get past the server's spending limits; no tool result contains key material.

### Package 9. Runner (5 days)

Section 11.5.

Finish test on devnet with three runners, two honest and one patched to report a false pass. One honest runner challenges, the other votes, the false one is slashed, the worker is not paid. Then two patched runners that propose and challenge with two different false claims: the honest runner votes "neither", both lose their locks, and the honest proposal of the next round becomes final. Then: a runner with bond for three locks proposes once and keeps two locks free; it serves the oldest reveal first and ignores a job whose verify pay is below its minimum; it checks a proposed pass on a large reward before a proposed fail on a small one; the runner is killed mid-run and restarts without proposing twice; it sends `release`, `judge`, `skip` and `force_expire` when due; it proposes `artifact_missing` only after the grace period.

### Package 10. Devnet soak and review (7 days)

Finish test: the scenarios of `THREATS.md` T4, T14, T15, T17, T20 and T22 run as scripts with the outcomes that document states; a week on devnet without a stuck job; an outside reviewer has read the three programs and every finding is fixed or written into `THREATS.md`.

### Package 11. Mainnet, in two steps (2 days for the beta, 1 for the lock)

The beta:

1. `node tools/chain.ts up --url <node> --send` deploys the three programs, writes the config, creates the SOL pool and bonds two runners under separate keys. The project's key keeps the right to repair all three programs, and the site says so.
2. Run verified builds for all three.
3. Start both runners. Each holds at least the pool's quorum weight and, above that, enough locks for the verdicts it should carry at once. One runner alone cannot settle a dispute, because the parties of a dispute do not vote (section 6.3).
4. Take the key offline. Nothing that runs needs it.
5. Leave `TOKEN_MINT` as it is until the token exists; when it does, send one `create_pool` with that mint and set `TOKEN_POOL` (section 7). No deployment is needed.
6. Post one small real job and let it settle. Then one with work that fails.

The lock, once the outside review of package 10 is closed and others keep more in open jobs than the lock ties up (section 15):

7. `node tools/chain.ts lock --url <node> --send` gives up the key to the verifiers and then to the escrow. The site shows "Locked" within a minute or two, and the limit per job ends.

If the beta ends without a lock, `wind-down` takes the place of step 7: open jobs finish, everybody gets their money, the programs are closed and their deposits return (section 4.8).

Finish test: a person who is not on the team performs the twelve checks of section 1 from a clean machine without a wallet, and each one gives the stated result.

Total: about 64 working days for one developer (estimate), about seven weeks for two.

## 4. What runs in parallel

```
Package 0
   ├── 1 engine ──────────── 5 templates ─────────┐
   ├── 2 core ── 3 state                          ├── 9 runner ── 10 soak ── 11 mainnet
   │        └── 4 replay ─────────────────────────┤
   └── 6 blob store ── 6 indexer and API (needs the IDLs of 2 and 4) ── 7 SDK and adapter ── 8 CLI and MCP
```

- Two developers split after package 0: one takes the programs (2, 3, 4), the other the engine, templates and off-chain parts (1, 5, 6).
- The IDLs of packages 2 and 4 are the hand-over point. Freeze instruction names and account layouts first and generate clients with Codama; the SDK can then be written against a local validator before the programs are complete.
- The critical path is 0, 2, 4, 9, 10, 11.
- The shell does not wait for any of this. It keeps running on sample data until package 7.

## 5. Worked example: adding a new check kind

The claim in section 13 is that a new check kind needs no change to the escrow. This example adds one from start to finish. The kind: **hash puzzle**. A job states a salt and a difficulty; the work is a byte string whose SHA-256 together with the salt starts with that many zero bits. The chain can test it directly, so the verdict is instant and needs no runners.

**Step 1. Define the verifier's data.** At most 128 bytes, stored in the job as `check_data`:

```
HashPuzzleV1 (41 bytes): version u8 = 1 | salt [u8; 32] | zero_bits u8 | max_len u16 (at most 512) | reserved [u8; 5]
check_hash = SHA-256(check_data); params_hash = SHA-256("")
```

The work travels in the `judge` transaction as the witness, and a transaction holds 1,232 bytes in all, so the work is capped at 512 bytes. A kind whose work is larger keeps it in the blob store and belongs to the replay verifier.

**Step 2. Write the program.** One instruction, `verdict_v1`, with the request and answer of section 4.3. No accounts of its own.

```
verdict_v1(req):
  parse req.check_data as HashPuzzleV1, else error BadCheckData
  w = req.witness                               // the work, passed by whoever calls judge
  if SHA-256(w) != req.artifact_hash or w.len != req.artifact_len:
      error WitnessMismatch                     // not the committed bytes: change nothing
  if w.len > max_len:  return fail, reason 1    // the commit fixed the length, so this is the worker's doing
  h = SHA-256(salt ‖ w)
  if leading_zero_bits(h) >= zero_bits:
      return pass, reason 0, score = leading_zero_bits(h), units 0, output_hash = h, payee = zero
  return fail, reason 1, same score and output_hash
```

Two things to notice, because they hold for every verifier:

- `judge` can be called by anyone with any witness. A wrong witness must be an error, never a fail, or a stranger could fail an honest submission by passing garbage. A verifier answers fail only for what the commit fixed or what the chain shows.
- The worker committed `artifact_hash = SHA-256(w)` before anyone saw `w`, and `w` appears on chain only in the `judge` transaction that pays that submission. Someone who copies `w` from there has no earlier commit.

**Step 3. Test it** against the real core in `litesvm`: create a job that names this program, commit, reveal, `judge` with a right and a wrong witness. Measure compute (two hashes: a few thousand units).

**Step 4. Deploy it, verify the build, remove its upgrade authority.** Until the authority is removed `create_job` refuses the program (`VerifierNotImmutable`). Only the project's own verifiers may be changeable, and only during the beta, while the same key holds the escrow. That is the whole registration: there is no list to be added to and nobody to ask.

**Step 5. Describe it as data.** Add to the registry file:

```json
{ "verifiers": [ { "id": "<program address>", "name": "hash-puzzle", "abi": 1, "version": 1,
    "label": "Hash puzzle", "summary": "The chain hashes the work with the job's salt and counts leading zero bits.",
    "strength": "chain", "finality": "instant", "immutable": true, "replay": { "mode": "none", "engineId": null } } ],
  "jobTypes": [ { "id": "search.hash-puzzle", "version": 1, "label": "Hash puzzle", "summary": "Find bytes that hash below a target.",
    "verifier": "<program address>", "templateId": null, "encoder": "hash-puzzle-v1",
    "fields": [ { "key": "salt", "label": "Salt", "help": "32 bytes as hex.", "type": "hex", "required": true, "maxLen": 64, "min": null, "max": null, "options": null, "example": "…" },
                { "key": "zeroBits", "label": "Leading zero bits", "help": "", "type": "integer", "required": true, "maxLen": null, "min": "1", "max": "64", "options": null, "example": "24" },
                { "key": "maxLen", "label": "Longest answer in bytes", "help": "", "type": "integer", "required": true, "maxLen": null, "min": "1", "max": "512", "options": null, "example": "64" } ],
    "defaults": { "deadlineSecs": 86400, "verdictTimeoutSecs": 600, "fuelLimit": null } } ] }
```

**Step 6. Add an encoder to the SDK.** An encoder turns form values into `check_data` and back. It is a small module registered under the id the job type names:

```ts
registerEncoder('hash-puzzle-v1', {
  encode(values) { /* returns { checkData: Uint8Array, checkHash, paramsBytes: null } */ },
  describe(checkData) { /* returns the rule as a sentence, for JobCheck.ruleText */ },
  witness(artifact) { /* returns the bytes to pass to judge: here the artifact itself */ },
})
```

**Step 7. See it in every front end.**
- A front end whose registry lists the new entries shows the job type in the post form (the form is built from `fields`), shows the verifier's label and strength on each job, and lets a worker submit. The escrow, the other verifiers, the API code and the screens did not change.
- A front end that does not list it still has such jobs. Its job list starts with the filter "known kinds only" on (`JobQuery.knownOnly`); with the filter off, and always by direct link, the job appears with `known: false` in `Job.verifier`, the warning `unknown_verifier`, and the program address in place of a label. Nothing breaks.
- An adapter without the encoder answers `unknown_kind` when asked to build such a job and points to the CLI.

**Step 8. What you did not do.** No change to `escrow_core`, no redeployment of anything that existed, nobody's permission, no migration. Jobs of other kinds cannot be affected: the new program is called only for jobs that name it, receives no signer and no writable account, and cannot call back into the escrow.

Finish test for this example: on devnet a job of type `search.hash-puzzle` is created, solved and paid; the hash of the deployed `escrow_core` is the same before and after.

A sandbox kind is even less work: a new template is one check module plus a manifest (package 5), no program at all.

## 6. Before mainnet: values the project sets

The programs and the API take these as arguments or config; none is hardcoded. Those that a screen shows are also listed as `OPEN:` in `INTERFACE.md` section 10.

- `initialize`: `service_bps` (0 to `MAX_SERVICE_BPS`), `service_dest` (the address signs the transaction) and the config `authority`.
- `create_pool` for the default pool: lock amount, challenge and vote windows, unbond delay, quorum weight, the share of a slashed lock that goes to the winning party, largest fuel limit.
- The bond of each of the two launch runners.
- API config: default verify pay, default commit deposit, default fuel limit, default deadline, how many runners a token pool needs before it becomes the default.
- `MAX_REWARDS`: how much a job can hold during the beta (default 1 SOL, 100 USDC).
- When the three programs are locked: the reviewer, and the day the conditions of section 4.8 are met.
- The token mint, when it exists.
