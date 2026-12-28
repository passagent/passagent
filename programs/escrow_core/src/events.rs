//! Read by packages/sdk/src/events.ts, field by field in this order.
use anchor_lang::prelude::*;

#[event]
pub struct JobCreated {
    pub job: Pubkey,
    pub poster: Pubkey,
    pub nonce: u64,
    pub created_slot: u64,
    pub verifier: Pubkey,
    pub reward_mint: Pubkey,
    pub reward: u64,
    pub service_amount: u64,
    pub verify_pay: u64,
    pub commit_deposit: u64,
    pub deadline: i64,
    pub verdict_timeout_secs: u32,
    pub max_artifact_len: u32,
    pub check_hash: [u8; 32],
    pub params_hash: [u8; 32],
    pub meta_hash: [u8; 32],
    pub parent: Pubkey,
    pub only_worker: Pubkey,
    pub check_data: Vec<u8>,
}
#[event]
pub struct SubmissionCommitted {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub worker: Pubkey,
    pub seq: u32,
    pub commit_slot: u64,
    pub commitment: [u8; 32],
    pub deposit: u64,
}
#[event]
pub struct SubmissionRevealed {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub worker: Pubkey,
    pub seq: u32,
    pub artifact_hash: [u8; 32],
    pub artifact_len: u32,
    pub seed: [u8; 32],
}
#[event]
pub struct SubmissionAbandoned {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub seq: u32,
    pub deposit: u64,
}
#[event]
pub struct SubmissionPassed {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub worker: Pubkey,
    pub seq: u32,
    pub digest: [u8; 32],
    pub reason: u16,
    pub score: u64,
    pub units: u64,
    pub output_hash: [u8; 32],
    pub payee: Pubkey,
}
#[event]
pub struct SubmissionFailed {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub worker: Pubkey,
    pub seq: u32,
    pub digest: [u8; 32],
    pub reason: u16,
    pub score: u64,
    pub units: u64,
    pub output_hash: [u8; 32],
    pub payee: Pubkey,
}
#[event]
pub struct SubmissionUnjudged {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub seq: u32,
    pub forced: bool,
}
#[event]
pub struct JobPaid {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub worker: Pubkey,
    pub reward: u64,
    pub mint: Pubkey,
    pub bonus: u64,
    pub digest: [u8; 32],
}
#[event]
pub struct JobReturned {
    pub job: Pubkey,
    pub poster: Pubkey,
    pub reward: u64,
    pub mint: Pubkey,
    pub bonus: u64,
}
#[event]
pub struct JobClosed {
    pub job: Pubkey,
    pub returned: u64,
}
#[event]
pub struct SubmissionClosed {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub worker: Pubkey,
    pub returned: u64,
}
