//! Read by packages/sdk/src/events.ts, field by field in this order. `runner` in a verdict event is the authority.
use anchor_lang::prelude::*;

#[event]
pub struct VerdictProposed {
    pub submission: Pubkey,
    pub job: Pubkey,
    pub pool: Pubkey,
    pub runner: Pubkey,
    pub round: u32,
    pub digest: [u8; 32],
    pub status: u8,
    pub reason: u16,
    pub score: u64,
    pub units: u64,
    pub output_hash: [u8; 32],
    pub challenge_ends_at: i64,
}
#[event]
pub struct VerdictChallenged {
    pub submission: Pubkey,
    pub job: Pubkey,
    pub pool: Pubkey,
    pub runner: Pubkey,
    pub round: u32,
    pub digest: [u8; 32],
    pub status: u8,
    pub reason: u16,
    pub score: u64,
    pub units: u64,
    pub output_hash: [u8; 32],
    pub vote_ends_at: i64,
}
#[event]
pub struct VerdictVoted {
    pub submission: Pubkey,
    pub job: Pubkey,
    pub pool: Pubkey,
    pub runner: Pubkey,
    pub round: u32,
    pub side: u8,
    pub weight: u64,
}
#[event]
pub struct VerdictResolved {
    pub submission: Pubkey,
    pub job: Pubkey,
    pub pool: Pubkey,
    pub round: u32,
    pub outcome: u8,
    /// Zero after a round without a verdict.
    pub final_digest: [u8; 32],
}
#[event]
pub struct RunnerBonded {
    pub pool: Pubkey,
    pub runner: Pubkey,
    pub authority: Pubkey,
    pub amount: u64,
}
#[event]
pub struct RunnerUnbonding {
    pub pool: Pubkey,
    pub runner: Pubkey,
    pub authority: Pubkey,
    pub amount: u64,
    pub available_at: i64,
}
#[event]
pub struct RunnerWithdrawn {
    pub pool: Pubkey,
    pub runner: Pubkey,
    pub authority: Pubkey,
    pub amount: u64,
}
#[event]
pub struct PoolCreated {
    pub pool: Pubkey,
    pub creator: Pubkey,
    pub bond_mint: Pubkey,
    pub lock_amount: u64,
    pub challenge_secs: u32,
    pub vote_secs: u32,
    pub unbond_delay_secs: u32,
    pub quorum_weight: u64,
    pub max_fuel: u64,
    pub engine_id: [u8; 32],
    pub slash_to_party_bps: u16,
}
