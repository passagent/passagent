//! Accounts of the escrow. The layouts are frozen: verifiers read `Job` and `Submission` byte by byte. DESIGN.md section 4.1.
use anchor_lang::prelude::*;

pub const REVEAL_SLOTS: u64 = 400;
pub const MIN_DEADLINE_SECS: i64 = 600;
pub const MAX_DEADLINE_SECS: i64 = 7_776_000;
pub const MIN_VERDICT_TIMEOUT_SECS: u32 = 600;
pub const MAX_VERDICT_TIMEOUT_SECS: u32 = 604_800;
pub const FORCE_EXPIRE_FACTOR: i64 = 2;
/// A submission that reaches the head late gets this long to be judged before it can be put aside.
pub const HEAD_WAIT_SECS: i64 = 600;
pub const MAX_CHECK_DATA: usize = 128;
pub const MAX_SERVICE_BPS: u16 = 500;
pub const MIN_COMMIT_DEPOSIT: u64 = 1_000_000;
/// The longest a job can go on after new ones were stopped: the latest deadline, and one verdict after it.
pub const CLOSING_SECS: i64 = MAX_DEADLINE_SECS + MAX_VERDICT_TIMEOUT_SECS as i64;

pub const OPEN: u8 = 0;
pub const PAID: u8 = 1;
pub const REFUNDED: u8 = 2;

pub const COMMITTED: u8 = 0;
pub const REVEALED: u8 = 1;
pub const PASSED: u8 = 2;
pub const FAILED: u8 = 3;
pub const ABANDONED: u8 = 4;
pub const UNJUDGED: u8 = 5;

#[account]
pub struct Config {
    pub version: u8,
    pub bump: u8,
    /// May call `set_config`. Zero: nobody.
    pub authority: Pubkey,
    pub service_bps: u16,
    pub service_dest: Pubkey,
    /// Since when no job can be posted. Zero: jobs can be posted. Only while this program can still be changed (`set_closed`).
    pub closed_at: i64,
    pub reserved: [u8; 56],
}
impl Config {
    pub const SIZE: usize = 140;
    /// New jobs were stopped so long ago that none can be under way any more.
    pub fn over(&self, now: i64) -> bool {
        self.closed_at != 0 && now > self.closed_at.saturating_add(CLOSING_SECS)
    }
}

#[account]
pub struct Job {
    pub version: u8,
    pub bump: u8,
    pub state: u8,
    pub verifier_abi: u8,
    pub poster: Pubkey,
    pub nonce: u64,
    pub verifier: Pubkey,
    /// Zero: SOL.
    pub reward_mint: Pubkey,
    pub reward: u64,
    pub service_amount: u64,
    pub verify_pay: u64,
    pub commit_deposit: u64,
    pub bonus: u64,
    pub created_at: i64,
    pub created_slot: u64,
    pub deadline: i64,
    pub verdict_timeout_secs: u32,
    pub max_artifact_len: u32,
    pub commit_count: u32,
    pub head_seq: u32,
    pub check_hash: [u8; 32],
    pub params_hash: [u8; 32],
    pub meta_hash: [u8; 32],
    pub parent: Pubkey,
    pub check_data_len: u8,
    pub check_data: [u8; 128],
    pub winner: Pubkey,
    pub winner_digest: [u8; 32],
    pub paid_at: i64,
    /// Zero: anyone may commit.
    pub only_worker: Pubkey,
    pub head_since: i64,
    pub reserved: [u8; 11],
}
impl Job {
    pub const SIZE: usize = 576;
    pub fn data(&self) -> &[u8] {
        &self.check_data[..(self.check_data_len as usize).min(MAX_CHECK_DATA)]
    }
    /// The queue moves on: the next submission becomes the head now.
    pub fn next_head(&mut self, now: i64) {
        self.head_seq += 1;
        self.head_since = now;
    }
}

#[account]
pub struct Submission {
    pub version: u8,
    pub bump: u8,
    pub state: u8,
    pub verdict_status: u8,
    pub job: Pubkey,
    /// Tells this job from a later one at the same address.
    pub job_created_slot: u64,
    pub seq: u32,
    pub worker: Pubkey,
    pub commitment: [u8; 32],
    pub commit_slot: u64,
    pub committed_at: i64,
    /// What this account still holds above its rent.
    pub deposit: u64,
    pub artifact_hash: [u8; 32],
    pub artifact_len: u32,
    pub seed: [u8; 32],
    pub revealed_at: i64,
    pub verdict_reason: u16,
    pub verdict_score: u64,
    pub verdict_units: u64,
    pub verdict_output_hash: [u8; 32],
    pub verdict_digest: [u8; 32],
    pub settled_at: i64,
    pub payee: Pubkey,
    pub reserved: [u8; 26],
}
impl Submission {
    pub const SIZE: usize = 368;
    pub fn of(&self, job: &Pubkey, account: &Job) -> bool {
        self.job == *job && self.job_created_slot == account.created_slot
    }
}
