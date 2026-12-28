//! Claims about a submission: the proposal, the objection, and the answer the escrow gets.
use crate::{errors::ReplayError, events::*, state::*};
use anchor_lang::prelude::*;
use escrow_core::{
    state::{OPEN, REVEALED},
    Job, Submission,
};
use verdict_abi::{digest as digest_of, input_hash, VerdictRequestV1, VerdictV1, ABI, FAIL, PASS};

pub struct Said {
    pub status: u8,
    pub reason: u16,
    pub score: u64,
    pub units: u64,
    pub output_hash: [u8; 32],
    pub digest: [u8; 32],
}
impl Said {
    /// The rules both kinds of claim share.
    fn check(&self, job: &Account<Job>, s: &Account<Submission>, pool: &Account<Pool>, runner: &Runner) -> Result<()> {
        require!(s.of(&job.key(), job), ReplayError::AttestationMismatch);
        require!(job.verifier == crate::ID && job.state == OPEN, ReplayError::JobNotOpen);
        let (named, fuel_limit) = read_check(job.data()).ok_or(ReplayError::PoolMismatch)?;
        require!(named == pool.key(), ReplayError::PoolMismatch);
        require!(s.state == REVEALED, ReplayError::NotRevealed);
        // a job that could run out of time before any verdict is final is not served
        require!(job.verdict_timeout_secs as u64 >= pool.challenge_secs as u64 + pool.vote_secs as u64 + TIMEOUT_MARGIN_SECS as u64, ReplayError::TimeoutTooShort);
        require!(self.units <= fuel_limit && fuel_limit <= pool.max_fuel, ReplayError::FuelOverLimit);
        require!((self.status == PASS && self.reason == 0) || (self.status == FAIL && self.reason != 0), ReplayError::InvalidClaim);
        let want = digest_of(&job.check_hash, &input_hash(&job.params_hash, &s.artifact_hash, &s.seed), self.status, self.reason, self.score, self.units, &self.output_hash);
        require!(want == self.digest, ReplayError::DigestMismatch);
        require!(runner.free() >= pool.lock_amount, ReplayError::BondTooLow);
        Ok(())
    }
    fn claim(&self, runner: Pubkey, at: i64) -> Claim {
        Claim { runner, status: self.status, reason: self.reason, score: self.score, units: self.units, output_hash: self.output_hash, digest: self.digest, at }
    }
}

#[derive(Accounts)]
pub struct Propose<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub job: Box<Account<'info, Job>>,
    pub submission: Box<Account<'info, Submission>>,
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [b"runner", pool.key().as_ref(), authority.key().as_ref()], bump = runner.bump)]
    pub runner: Box<Account<'info, Runner>>,
    #[account(init_if_needed, payer = authority, space = Attestation::SIZE, seeds = [b"att", submission.key().as_ref()], bump)]
    pub attestation: Box<Account<'info, Attestation>>,
    pub system_program: Program<'info, System>,
}
pub fn propose(ctx: Context<Propose>, said: Said) -> Result<()> {
    let a = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let t = &mut a.attestation;
    if t.version == 0 {
        t.version = 1;
        t.bump = ctx.bumps.attestation;
        t.submission = a.submission.key();
        t.rent_payer = a.authority.key();
    } else if t.submission_commit_slot != a.submission.commit_slot {
        // left over from an earlier submission at this address. It has to be wound up first, then it is written over
        require!(t.wound_up(), ReplayError::VotesUnsettled);
        if t.state == FINAL {
            t.round += 1;
        }
    } else {
        require!(t.state == NONE, ReplayError::AlreadyProposed);
        require!(t.votes_settled == t.voters, ReplayError::VotesUnsettled);
    }
    said.check(&a.job, &a.submission, &a.pool, &a.runner)?;
    require!(said.reason != REASON_ARTIFACT_MISSING || now >= a.submission.revealed_at + ARTIFACT_GRACE_SECS, ReplayError::GraceNotOver);

    a.runner.locked += a.pool.lock_amount;
    a.runner.verdicts += 1;
    a.runner.last_active = now;
    t.job = a.job.key();
    t.pool = a.pool.key();
    t.state = PROPOSED;
    t.outcome = 0;
    t.proposed = said.claim(a.runner.key(), now);
    t.challenge = Claim::default();
    t.challenge_ends_at = now + a.pool.challenge_secs as i64;
    t.vote_ends_at = 0;
    (t.votes_proposed, t.votes_challenge, t.votes_neither) = (0, 0, 0);
    (t.voters, t.votes_settled) = (0, 0);
    (t.final_side, t.locks_released) = (0, 0);
    (t.slash_pot, t.winning_weight) = (0, 0);
    t.submission_commit_slot = a.submission.commit_slot;
    emit!(VerdictProposed {
        submission: t.submission,
        job: t.job,
        pool: t.pool,
        runner: a.authority.key(),
        round: t.round,
        digest: said.digest,
        status: said.status,
        reason: said.reason,
        score: said.score,
        units: said.units,
        output_hash: said.output_hash,
        challenge_ends_at: t.challenge_ends_at,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Challenge<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub job: Box<Account<'info, Job>>,
    pub submission: Box<Account<'info, Submission>>,
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [b"runner", pool.key().as_ref(), authority.key().as_ref()], bump = runner.bump)]
    pub runner: Box<Account<'info, Runner>>,
    #[account(mut, seeds = [b"att", submission.key().as_ref()], bump = attestation.bump)]
    pub attestation: Box<Account<'info, Attestation>>,
    pub system_program: Program<'info, System>,
}
pub fn challenge(ctx: Context<Challenge>, said: Said) -> Result<()> {
    let a = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let t = &mut a.attestation;
    require!(t.submission_commit_slot == a.submission.commit_slot, ReplayError::AttestationMismatch);
    require!(t.state != CHALLENGED, ReplayError::AlreadyChallenged);
    require!(t.state == PROPOSED, ReplayError::WrongState);
    require!(now < t.challenge_ends_at, ReplayError::ChallengeWindowClosed);
    require!(t.proposed.runner != a.runner.key(), ReplayError::SelfChallenge);
    require!(t.proposed.digest != said.digest, ReplayError::SameVerdict);
    said.check(&a.job, &a.submission, &a.pool, &a.runner)?;

    a.runner.locked += a.pool.lock_amount;
    a.runner.challenges += 1;
    a.runner.last_active = now;
    t.challenge = said.claim(a.runner.key(), now);
    t.state = CHALLENGED;
    t.vote_ends_at = now + a.pool.vote_secs as i64;
    emit!(VerdictChallenged {
        submission: t.submission,
        job: t.job,
        pool: t.pool,
        runner: a.authority.key(),
        round: t.round,
        digest: said.digest,
        status: said.status,
        reason: said.reason,
        score: said.score,
        units: said.units,
        output_hash: said.output_hash,
        vote_ends_at: t.vote_ends_at,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Release<'info> {
    pub caller: Signer<'info>,
    #[account(mut)]
    pub attestation: Box<Account<'info, Attestation>>,
    #[account(mut, address = attestation.proposed.runner)]
    pub proposer: Box<Account<'info, Runner>>,
    #[account(address = attestation.pool)]
    pub pool: Box<Account<'info, Pool>>,
}
pub fn release(ctx: Context<Release>) -> Result<()> {
    let a = ctx.accounts;
    let t = &mut a.attestation;
    require!(t.state == PROPOSED, ReplayError::WrongState);
    require!(Clock::get()?.unix_timestamp >= t.challenge_ends_at, ReplayError::ChallengeWindowOpen);
    a.proposer.unlock(a.pool.lock_amount);
    t.state = FINAL;
    t.outcome = UNCHALLENGED;
    t.final_side = SIDE_PROPOSED;
    t.locks_released |= PROPOSER_FREE;
    emit!(VerdictResolved { submission: t.submission, job: t.job, pool: t.pool, round: t.round, outcome: UNCHALLENGED, final_digest: t.proposed.digest });
    Ok(())
}

#[derive(Accounts)]
pub struct Verdict<'info> {
    /// CHECK: not read
    pub job: UncheckedAccount<'info>,
    pub submission: Box<Account<'info, Submission>>,
}
/// Remaining accounts: the record of the submission, then the authority of the runner whose claim stands. A caller that leaves one out or passes a wrong
/// one gets an error and no answer, so nobody can make a verdict look pending.
pub fn verdict(ctx: Context<Verdict>, req: VerdictRequestV1) -> Result<VerdictV1> {
    let rest = ctx.remaining_accounts;
    let s = &ctx.accounts.submission;
    let me = Pubkey::find_program_address(&[b"att", s.key().as_ref()], &crate::ID).0;
    let record = rest.first().filter(|a| *a.key == me).ok_or(ReplayError::AttestationMismatch)?;
    if *record.owner != crate::ID || record.data_is_empty() {
        return Ok(VerdictV1::pending());
    }
    let t = Box::new(Attestation::try_deserialize(&mut &record.try_borrow_data()?[..])?);
    let now = Clock::get()?.unix_timestamp;
    let Some(c) = (t.submission_commit_slot == s.commit_slot).then(|| t.standing(now)).flatten() else {
        return Ok(VerdictV1::pending());
    };
    require!(read_check(&req.check_data).is_some_and(|(pool, _)| pool == t.pool), ReplayError::PoolMismatch);
    // the record names the runner account. The address that is paid is the one that account derives from
    let payee = rest.get(1).filter(|p| Pubkey::find_program_address(&[b"runner", t.pool.as_ref(), p.key.as_ref()], &crate::ID).0 == c.runner).ok_or(ReplayError::AttestationMismatch)?;
    Ok(VerdictV1 { abi: ABI, status: c.status, reason: c.reason, score: c.score, units: c.units, output_hash: c.output_hash, payee: *payee.key })
}
