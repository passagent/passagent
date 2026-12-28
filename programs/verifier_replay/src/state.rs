//! Accounts of the replay verifier. The layouts are frozen. DESIGN.md section 6.1.
use anchor_lang::prelude::*;
use verdict_abi::NATIVE;

/// How long a runner has to look for work that cannot be fetched before it may say so.
pub const ARTIFACT_GRACE_SECS: i64 = 300;
/// What a job's verdict timeout has to leave after both windows of the pool.
pub const TIMEOUT_MARGIN_SECS: u32 = 600;
pub const REASON_ARTIFACT_MISSING: u16 = 20;

#[account]
pub struct Pool {
    pub version: u8,
    pub bump: u8,
    pub slash_to_party_bps: u16,
    pub creator: Pubkey,
    pub nonce: u64,
    pub bond_mint: Pubkey,
    pub lock_amount: u64,
    pub challenge_secs: u32,
    pub vote_secs: u32,
    pub unbond_delay_secs: u32,
    pub quorum_weight: u64,
    pub max_fuel: u64,
    pub engine_id: [u8; 32],
    pub created_at: i64,
    pub reserved: [u8; 48],
}
impl Pool {
    pub const SIZE: usize = 208;
}

#[account]
pub struct Runner {
    pub version: u8,
    pub bump: u8,
    pub reserved0: [u8; 2],
    pub pool: Pubkey,
    pub authority: Pubkey,
    /// Includes what is locked, leaves out what is on its way out.
    pub bonded: u64,
    pub locked: u64,
    pub unbonding: u64,
    pub unbond_at: i64,
    pub verdicts: u64,
    pub challenges: u32,
    pub votes: u32,
    pub disputes_won: u32,
    pub disputes_lost: u32,
    pub slashed: u64,
    pub last_active: i64,
    pub reserved: [u8; 44],
}
impl Runner {
    pub const SIZE: usize = 192;
    pub fn free(&self) -> u64 {
        self.bonded.saturating_sub(self.locked)
    }
    pub fn unlock(&mut self, amount: u64) {
        self.locked = self.locked.saturating_sub(amount);
    }
    /// A lock that is lost: it leaves the bond as well.
    pub fn slash(&mut self, amount: u64) {
        self.unlock(amount);
        self.bonded = self.bonded.saturating_sub(amount);
        self.slashed = self.slashed.saturating_add(amount);
    }
}

pub const NONE: u8 = 0;
pub const PROPOSED: u8 = 1;
pub const CHALLENGED: u8 = 2;
pub const FINAL: u8 = 3;

pub const UNCHALLENGED: u8 = 1;
pub const PROPOSED_STANDS: u8 = 2;
pub const CHALLENGE_WINS: u8 = 3;
/// Only in events: a round that ended without a verdict.
pub const BOTH_WRONG: u8 = 4;
pub const UNDECIDED: u8 = 5;

pub const SIDE_PROPOSED: u8 = 1;
pub const SIDE_CHALLENGE: u8 = 2;
pub const SIDE_NEITHER: u8 = 3;

pub const PROPOSER_FREE: u8 = 1;
pub const CHALLENGER_FREE: u8 = 2;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default)]
pub struct Claim {
    /// The runner account, not its authority. Zero: there is no claim.
    pub runner: Pubkey,
    pub status: u8,
    pub reason: u16,
    pub score: u64,
    pub units: u64,
    pub output_hash: [u8; 32],
    pub digest: [u8; 32],
    pub at: i64,
}

#[account]
pub struct Attestation {
    pub version: u8,
    pub bump: u8,
    pub state: u8,
    pub outcome: u8,
    pub submission: Pubkey,
    pub job: Pubkey,
    pub pool: Pubkey,
    pub rent_payer: Pubkey,
    pub round: u32,
    pub proposed: Claim,
    pub challenge: Claim,
    pub challenge_ends_at: i64,
    pub vote_ends_at: i64,
    pub votes_proposed: u64,
    pub votes_challenge: u64,
    pub votes_neither: u64,
    pub voters: u32,
    pub votes_settled: u32,
    pub final_side: u8,
    pub locks_released: u8,
    pub slash_pot: u64,
    pub winning_weight: u64,
    /// The commit this record was opened for. A later submission at the same address has another one.
    pub submission_commit_slot: u64,
    pub reserved: [u8; 16],
}
impl Attestation {
    pub const SIZE: usize = 480;
    /// Nothing hangs on this record any more: no lock of a party, no vote to settle.
    pub fn wound_up(&self) -> bool {
        self.parties_free() && self.votes_settled == self.voters && (self.state == NONE || self.state == FINAL)
    }
    pub fn parties_free(&self) -> bool {
        self.locks_released & PROPOSER_FREE != 0 && (self.challenge.runner == NATIVE || self.locks_released & CHALLENGER_FREE != 0)
    }
    /// The claim that stands now, if one does.
    pub fn standing(&self, now: i64) -> Option<&Claim> {
        match (self.state, self.final_side) {
            (PROPOSED, _) if now >= self.challenge_ends_at => Some(&self.proposed),
            (FINAL, SIDE_CHALLENGE) => Some(&self.challenge),
            (FINAL, _) => Some(&self.proposed),
            _ => None,
        }
    }
}

#[account]
pub struct Vote {
    pub version: u8,
    pub bump: u8,
    pub side: u8,
    pub reserved0: u8,
    pub attestation: Pubkey,
    pub runner: Pubkey,
    pub round: u32,
    pub weight: u64,
    pub reserved: [u8; 8],
}
impl Vote {
    pub const SIZE: usize = 96;
}

/// `Job.check_data` of a replay job, 45 bytes: version, pool, fuel limit, four spare bytes.
pub fn read_check(d: &[u8]) -> Option<(Pubkey, u64)> {
    if d.len() != 45 || d[0] != 1 {
        return None;
    }
    Some((Pubkey::new_from_array(d[1..33].try_into().ok()?), u64::from_le_bytes(d[33..41].try_into().ok()?)))
}
