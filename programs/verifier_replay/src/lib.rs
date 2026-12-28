//! Verdicts of checks that run off the chain. Runners lock a bond, report what a check said and can object to each other; bonded votes settle a dispute.
//! Nobody else has a say, and nobody can change a pool. This program does not run checks: everybody can, with the engine whose hash is in the pool.
//! DESIGN.md section 6.
use anchor_lang::prelude::*;
use verdict_abi::{VerdictRequestV1, VerdictV1};

pub mod bond;
pub mod claim;
pub mod dispute;
pub mod errors;
pub mod events;
pub mod state;

use bond::*;
use claim::*;
use dispute::*;
pub use errors::ReplayError;

declare_id!("HYdGXAwsTcoX9qvHWpzC345SLaPAcqjkLj8wy6yFkHUu");

#[program]
pub mod verifier_replay {
    use super::*;

    /// Anyone can open a pool. Its rules never change.
    pub fn create_pool(ctx: Context<CreatePool>, args: CreatePoolArgs) -> Result<()> {
        bond::create_pool(ctx, args)
    }
    pub fn bond(ctx: Context<Bond>, amount: u64) -> Result<()> {
        bond::bond(ctx, amount)
    }
    pub fn request_unbond(ctx: Context<RequestUnbond>, amount: u64) -> Result<()> {
        bond::request_unbond(ctx, amount)
    }
    /// After the end of the service anyone can start the return of a bond nobody came for.
    pub fn retire(ctx: Context<Retire>) -> Result<()> {
        bond::retire(ctx)
    }
    pub fn withdraw(ctx: Context<Withdraw>) -> Result<()> {
        bond::withdraw(ctx)
    }
    pub fn close_runner(ctx: Context<Withdraw>) -> Result<()> {
        bond::close_runner(ctx)
    }
    /// The first claim of a round about a revealed submission.
    pub fn propose(ctx: Context<Propose>, status: u8, reason: u16, score: u64, units: u64, output_hash: [u8; 32], digest: [u8; 32]) -> Result<()> {
        claim::propose(ctx, Said { status, reason, score, units, output_hash, digest })
    }
    /// Another runner got another result.
    pub fn challenge(ctx: Context<Challenge>, status: u8, reason: u16, score: u64, units: u64, output_hash: [u8; 32], digest: [u8; 32]) -> Result<()> {
        claim::challenge(ctx, Said { status, reason, score, units, output_hash, digest })
    }
    /// A runner that is neither party says who is right: 1 the proposal, 2 the challenge, 3 neither.
    pub fn vote(ctx: Context<CastVote>, side: u8) -> Result<()> {
        dispute::vote(ctx, side)
    }
    pub fn resolve<'info>(ctx: Context<'info, Resolve<'info>>) -> Result<()> {
        dispute::resolve(ctx)
    }
    pub fn settle_vote<'info>(ctx: Context<'info, SettleVote<'info>>) -> Result<()> {
        dispute::settle_vote(ctx)
    }
    /// Frees the lock behind a claim nobody objected to.
    pub fn release(ctx: Context<Release>) -> Result<()> {
        claim::release(ctx)
    }
    pub fn close_attestation(ctx: Context<CloseAttestation>) -> Result<()> {
        dispute::close_attestation(ctx)
    }
    /// What the escrow asks.
    pub fn verdict_v1(ctx: Context<Verdict>, req: VerdictRequestV1) -> Result<VerdictV1> {
        claim::verdict(ctx, req)
    }
}
