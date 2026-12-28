//! A reward locked together with a check. Whoever passes the check is paid; nobody approves and nobody can refuse. After the deadline an unpaid reward
//! goes back to the poster and nowhere else. This program holds the money and keeps the queue. What a check is, it does not know: it asks the verifier
//! program that the job named when it was posted. DESIGN.md section 4 describes every instruction, 4.5 every way money leaves.
use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod judge;
pub mod post;
pub mod queue;
pub mod setup;
pub mod state;

pub use errors::CoreError;
use judge::*;
use post::*;
use queue::*;
use setup::*;
pub use state::{Config, Job, Submission};

declare_id!("dnBRx7DEyqh3w7GMb6o4n49MaU8rKyBTNZH3bprnTdP");

#[program]
pub mod escrow_core {
    use super::*;

    /// Once, by whoever can upgrade the program.
    pub fn initialize(ctx: Context<Initialize>, service_bps: u16, service_dest: Pubkey, authority: Pubkey) -> Result<()> {
        setup::initialize(ctx, service_bps, service_dest, authority)
    }
    /// The whole admin surface: the rate that new jobs copy, where that amount goes, and who may change the two.
    pub fn set_config(ctx: Context<SetConfig>, service_bps: Option<u16>, service_dest: Option<Pubkey>, authority: Option<Pubkey>) -> Result<()> {
        setup::set_config(ctx, service_bps, service_dest, authority)
    }
    /// Stops new jobs, or lets them in again. Only while the program can still be changed. Open jobs go on as before.
    pub fn set_closed(ctx: Context<SetClosed>, closed: bool) -> Result<()> {
        setup::set_closed(ctx, closed)
    }
    /// Locks a reward together with a check.
    pub fn create_job(ctx: Context<CreateJob>, args: CreateJobArgs) -> Result<()> {
        post::create_job(ctx, args)
    }
    /// Takes a place in the queue with the hash of the work and a deposit.
    pub fn commit(ctx: Context<Commit>, commitment: [u8; 32]) -> Result<()> {
        queue::commit(ctx, commitment)
    }
    /// Names the work behind the hash. The chain fixes the seed for its test in the same step.
    pub fn reveal(ctx: Context<Reveal>, artifact_hash: [u8; 32], artifact_len: u32, salt: [u8; 32]) -> Result<()> {
        queue::reveal(ctx, artifact_hash, artifact_len, salt)
    }
    /// Asks the verifier about the head of the queue, and pays when it passes. Anyone may send it.
    pub fn judge<'info>(ctx: Context<'info, Judge<'info>>, witness: Vec<u8>) -> Result<()> {
        judge::judge(ctx, witness)
    }
    /// Puts a submission aside whose worker did not show the work in time.
    pub fn skip(ctx: Context<Advance>) -> Result<()> {
        queue::skip(ctx)
    }
    /// Puts a submission aside that got no verdict in twice the time, without asking the verifier.
    pub fn force_expire(ctx: Context<Advance>) -> Result<()> {
        queue::force_expire(ctx)
    }
    /// After the deadline, with an empty queue: everything back to the poster.
    pub fn refund(ctx: Context<Refund>) -> Result<()> {
        post::refund(ctx)
    }
    /// Removes a paid job. Its rent goes to the poster, who decides when. Once new jobs are stopped, anyone can send it.
    pub fn close_job(ctx: Context<CloseJob>) -> Result<()> {
        post::close_job(ctx)
    }
    /// Removes a finished submission. Its rent, and a deposit that is still there, go to the worker.
    pub fn close_submission(ctx: Context<CloseSubmission>) -> Result<()> {
        queue::close_submission(ctx)
    }
}
