//! The queue: commit, reveal, and the ways out that need no verdict.
use crate::{errors::CoreError, events::*, state::*};
use anchor_lang::prelude::*;
use anchor_lang::system_program;
use verdict_abi::{commitment as commitment_of, move_lamports, seed as seed_of, NATIVE};

const SLOT_HASHES: Pubkey = pubkey!("SysvarS1otHashes111111111111111111111111111");

#[derive(Accounts)]
pub struct Commit<'info> {
    #[account(mut)]
    pub worker: Signer<'info>,
    #[account(mut)]
    pub job: Box<Account<'info, Job>>,
    #[account(init, payer = worker, space = Submission::SIZE, seeds = [b"sub", job.key().as_ref(), &job.commit_count.to_le_bytes()], bump)]
    pub submission: Box<Account<'info, Submission>>,
    pub system_program: Program<'info, System>,
}
pub fn commit(ctx: Context<Commit>, commitment: [u8; 32]) -> Result<()> {
    let a = ctx.accounts;
    let clock = Clock::get()?;
    require!(a.job.state == OPEN, CoreError::JobNotOpen);
    require!(clock.unix_timestamp <= a.job.deadline, CoreError::DeadlinePassed);
    require!(a.job.only_worker == NATIVE || a.job.only_worker == a.worker.key(), CoreError::WorkerNotAllowed);
    system_program::transfer(CpiContext::new(system_program::ID, system_program::Transfer { from: a.worker.to_account_info(), to: a.submission.to_account_info() }), a.job.commit_deposit)?;
    let seq = a.job.commit_count;
    a.submission.set_inner(Submission {
        version: 1,
        bump: ctx.bumps.submission,
        state: COMMITTED,
        verdict_status: 0,
        job: a.job.key(),
        job_created_slot: a.job.created_slot,
        seq,
        worker: a.worker.key(),
        commitment,
        commit_slot: clock.slot,
        committed_at: clock.unix_timestamp,
        deposit: a.job.commit_deposit,
        artifact_hash: [0; 32],
        artifact_len: 0,
        seed: [0; 32],
        revealed_at: 0,
        verdict_reason: 0,
        verdict_score: 0,
        verdict_units: 0,
        verdict_output_hash: [0; 32],
        verdict_digest: [0; 32],
        settled_at: 0,
        payee: NATIVE,
        reserved: [0; 26],
    });
    a.job.commit_count += 1;
    emit!(SubmissionCommitted { job: a.job.key(), submission: a.submission.key(), worker: a.worker.key(), seq, commit_slot: clock.slot, commitment, deposit: a.job.commit_deposit });
    Ok(())
}

#[derive(Accounts)]
pub struct Reveal<'info> {
    pub worker: Signer<'info>,
    pub job: Box<Account<'info, Job>>,
    #[account(mut)]
    pub submission: Box<Account<'info, Submission>>,
    /// CHECK: read through the system call, never loaded
    #[account(address = SLOT_HASHES)]
    pub slot_hashes: UncheckedAccount<'info>,
}
pub fn reveal(ctx: Context<Reveal>, artifact_hash: [u8; 32], artifact_len: u32, salt: [u8; 32]) -> Result<()> {
    let a = ctx.accounts;
    let clock = Clock::get()?;
    let (job, s) = (&a.job, &mut a.submission);
    require!(s.of(&job.key(), job) && s.worker == a.worker.key(), CoreError::SubmissionMismatch);
    require!(job.state == OPEN, CoreError::JobNotOpen);
    require!(s.state == COMMITTED, CoreError::NotCommitted);
    require!(clock.slot > s.commit_slot, CoreError::RevealTooEarly);
    require!(clock.slot <= s.commit_slot + REVEAL_SLOTS, CoreError::RevealWindowClosed);
    require!(artifact_len <= job.max_artifact_len, CoreError::ArtifactTooLarge);
    require!(commitment_of(&s.job, &s.worker, &artifact_hash, artifact_len, &salt) == s.commitment, CoreError::CommitmentMismatch);
    let slot_hash = slot_hash(s.commit_slot).ok_or(CoreError::SeedUnavailable)?;
    let me = s.key();
    s.artifact_hash = artifact_hash;
    s.artifact_len = artifact_len;
    s.seed = seed_of(&slot_hash, &me);
    s.revealed_at = clock.unix_timestamp;
    s.state = REVEALED;
    emit!(SubmissionRevealed { job: s.job, submission: me, worker: s.worker, seq: s.seq, artifact_hash, artifact_len, seed: s.seed });
    Ok(())
}
/// The hash the chain keeps for a slot, found by halving. The sysvar: how many entries as u64, then slot u64 and hash, the newest first.
fn slot_hash(slot: u64) -> Option<[u8; 32]> {
    let mut count = [0; 8];
    read_slot_hashes(&mut count, 0)?;
    let (mut from, mut to) = (0, u64::from_le_bytes(count).min(512));
    let mut entry = [0; 40];
    while from < to {
        let mid = (from + to) / 2;
        read_slot_hashes(&mut entry, 8 + 40 * mid)?;
        let at = u64::from_le_bytes(entry[..8].try_into().ok()?);
        if at == slot {
            return entry[8..].try_into().ok();
        }
        if at > slot {
            from = mid + 1;
        } else {
            to = mid;
        }
    }
    None
}
#[cfg(target_os = "solana")]
fn read_slot_hashes(into: &mut [u8], offset: u64) -> Option<()> {
    // SAFETY: the call writes exactly `into.len()` bytes, or fails
    let r = unsafe { solana_define_syscall::definitions::sol_get_sysvar(SLOT_HASHES.as_ref().as_ptr(), into.as_mut_ptr(), offset, into.len() as u64) };
    (r == 0).then_some(())
}
#[cfg(not(target_os = "solana"))]
fn read_slot_hashes(_: &mut [u8], _: u64) -> Option<()> {
    None
}

#[derive(Accounts)]
pub struct Advance<'info> {
    pub caller: Signer<'info>,
    #[account(mut)]
    pub job: Box<Account<'info, Job>>,
    #[account(mut)]
    pub submission: Box<Account<'info, Submission>>,
}
pub fn skip(ctx: Context<Advance>) -> Result<()> {
    let (job, s) = (&mut ctx.accounts.job, &mut ctx.accounts.submission);
    let clock = Clock::get()?;
    require!(s.of(&job.key(), job), CoreError::SubmissionMismatch);
    require!(job.state == OPEN, CoreError::JobNotOpen);
    require!(s.state == COMMITTED, CoreError::NotCommitted);
    require!(s.seq == job.head_seq, CoreError::NotHead);
    require!(clock.slot > s.commit_slot + REVEAL_SLOTS, CoreError::NotAbandoned);
    let deposit = s.deposit;
    move_lamports(&s.to_account_info(), &job.to_account_info(), deposit)?;
    job.bonus = job.bonus.checked_add(deposit).ok_or(CoreError::InvalidAmount)?;
    s.deposit = 0;
    s.state = ABANDONED;
    s.settled_at = clock.unix_timestamp;
    job.next_head(clock.unix_timestamp);
    emit!(SubmissionAbandoned { job: job.key(), submission: s.key(), seq: s.seq, deposit });
    Ok(())
}
pub fn force_expire(ctx: Context<Advance>) -> Result<()> {
    let (job, s) = (&mut ctx.accounts.job, &mut ctx.accounts.submission);
    let now = Clock::get()?.unix_timestamp;
    require!(s.of(&job.key(), job), CoreError::SubmissionMismatch);
    require!(job.state == OPEN, CoreError::JobNotOpen);
    require!(s.state == REVEALED, CoreError::NotRevealed);
    require!(s.seq == job.head_seq, CoreError::NotHead);
    require!(now > s.revealed_at + FORCE_EXPIRE_FACTOR * job.verdict_timeout_secs as i64 && now >= job.head_since + HEAD_WAIT_SECS, CoreError::NotExpired);
    s.state = UNJUDGED;
    s.settled_at = now;
    job.next_head(now);
    emit!(SubmissionUnjudged { job: job.key(), submission: s.key(), seq: s.seq, forced: true });
    Ok(())
}

#[derive(Accounts)]
pub struct CloseSubmission<'info> {
    pub caller: Signer<'info>,
    #[account(mut)]
    pub submission: Box<Account<'info, Submission>>,
    /// CHECK: the worker of the submission
    #[account(mut, address = submission.worker @ CoreError::SubmissionMismatch)]
    pub worker: UncheckedAccount<'info>,
    /// CHECK: the address the submission names. It may be closed, or hold a later job
    #[account(address = submission.job @ CoreError::SubmissionMismatch)]
    pub job: UncheckedAccount<'info>,
}
pub fn close_submission(ctx: Context<CloseSubmission>) -> Result<()> {
    let a = ctx.accounts;
    let s = &a.submission;
    if s.state == COMMITTED || s.state == REVEALED {
        let live = *a.job.owner == crate::ID && Job::try_deserialize(&mut &a.job.try_borrow_data()?[..]).is_ok_and(|j| j.state == OPEN && j.created_slot == s.job_created_slot);
        require!(!live, CoreError::NotTerminal);
    }
    emit!(SubmissionClosed { job: s.job, submission: s.key(), worker: s.worker, returned: s.get_lamports() });
    a.submission.close(a.worker.to_account_info())
}
