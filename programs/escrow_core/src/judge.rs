//! The one place where a verdict turns into money. DESIGN.md section 4.4, `judge`.
use crate::{
    errors::CoreError,
    events::*,
    post::{info, need},
    state::*,
};
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::Instruction,
    program::{get_return_data, invoke, set_return_data},
};
use verdict_abi::{
    coin::{balance, receives, Coin},
    digest as digest_of, input_hash, move_lamports, VerdictRequestV1, VerdictV1, ABI, FAIL, NATIVE, PASS, PENDING, VERDICT_V1,
};

#[derive(Accounts)]
pub struct Judge<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(mut)]
    pub job: Box<Account<'info, Job>>,
    #[account(mut)]
    pub submission: Box<Account<'info, Submission>>,
    /// CHECK: the worker of the submission
    #[account(mut, address = submission.worker @ CoreError::SubmissionMismatch)]
    pub worker: UncheckedAccount<'info>,
    /// CHECK: the verifier the job named
    #[account(address = job.verifier @ CoreError::VerifierMismatch)]
    pub verifier: UncheckedAccount<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: the destination in the config
    #[account(mut, address = config.service_dest)]
    pub service_dest: UncheckedAccount<'info>,
    /// CHECK: compared with the payee of the verdict
    #[account(mut)]
    pub payee: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: the mint of the job
    #[account(address = job.reward_mint)]
    pub mint: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the job
    #[account(mut)]
    pub vault: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the worker
    #[account(mut)]
    pub worker_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the service destination
    #[account(mut)]
    pub service_token: Option<UncheckedAccount<'info>>,
    /// CHECK: the poster, who gets the rent of the vault
    #[account(mut, address = job.poster)]
    pub poster: Option<UncheckedAccount<'info>>,
    /// CHECK: one of the two token programs
    pub token_program: Option<UncheckedAccount<'info>>,
    /// CHECK: its address is checked
    pub associated_token_program: Option<UncheckedAccount<'info>>,
}

pub fn judge<'info>(ctx: Context<'info, Judge<'info>>, witness: Vec<u8>) -> Result<()> {
    let (a, rest) = (ctx.accounts, ctx.remaining_accounts);
    let now = Clock::get()?.unix_timestamp;
    require!(a.submission.of(&a.job.key(), &a.job), CoreError::SubmissionMismatch);
    require!(a.job.state == OPEN, CoreError::JobNotOpen);
    require!(a.submission.state == REVEALED, CoreError::NotRevealed);
    require!(a.submission.seq == a.job.head_seq, CoreError::NotHead);

    let v = ask(a, rest, witness)?;
    if v.status == PENDING {
        require!(now > a.submission.revealed_at + a.job.verdict_timeout_secs as i64, CoreError::VerdictPending);
        a.submission.state = UNJUDGED;
        a.submission.settled_at = now;
        a.job.next_head(now);
        emit!(SubmissionUnjudged { job: a.job.key(), submission: a.submission.key(), seq: a.submission.seq, forced: false });
        return Ok(());
    }

    require!(v.payee == NATIVE || v.payee == a.payee.key(), CoreError::PayeeMismatch);
    let s = &mut a.submission;
    let digest = digest_of(&a.job.check_hash, &input_hash(&a.job.params_hash, &s.artifact_hash, &s.seed), v.status, v.reason, v.score, v.units, &v.output_hash);
    s.verdict_status = v.status;
    s.verdict_reason = v.reason;
    s.verdict_score = v.score;
    s.verdict_units = v.units;
    s.verdict_output_hash = v.output_hash;
    s.verdict_digest = digest;
    s.settled_at = now;
    let deposit = core::mem::take(&mut s.deposit);
    let (me, sub) = (a.job.to_account_info(), a.submission.to_account_info());

    if v.status == FAIL {
        a.submission.state = FAILED;
        let pay = a.job.verify_pay.min(deposit);
        let paid = if v.payee != NATIVE && can_receive(&a.payee, pay)? {
            move_lamports(&sub, &a.payee, pay)?;
            pay
        } else {
            0
        };
        move_lamports(&sub, &me, deposit - paid)?;
        a.submission.payee = if paid > 0 { v.payee } else { NATIVE };
        a.job.bonus = a.job.bonus.checked_add(deposit - paid).ok_or(CoreError::InvalidAmount)?;
        a.job.next_head(now);
        emit!(SubmissionFailed { job: *me.key, submission: *sub.key, worker: a.worker.key(), seq: a.submission.seq, digest, reason: v.reason, score: v.score, units: v.units, output_hash: v.output_hash, payee: a.submission.payee });
        return Ok(());
    }

    a.submission.state = PASSED;
    let bonus = core::mem::take(&mut a.job.bonus);
    let (mut lamports, mut service) = (bonus, 0);
    if a.job.reward_mint == NATIVE {
        lamports = lamports.checked_add(a.job.reward).ok_or(CoreError::InvalidAmount)?;
        service = a.job.service_amount;
    } else {
        pay_tokens(a, &me)?;
    }
    // the worker first, in full. The other two never stand in the way of that
    move_lamports(&sub, &a.worker, deposit)?;
    move_lamports(&me, &a.worker, lamports)?;
    if can_receive(&a.service_dest, service)? {
        move_lamports(&me, &a.service_dest, service)?;
    }
    if v.payee != NATIVE && a.job.verify_pay > 0 && can_receive(&a.payee, a.job.verify_pay)? {
        move_lamports(&me, &a.payee, a.job.verify_pay)?;
        a.submission.payee = v.payee;
    }
    a.job.state = PAID;
    a.job.winner = *sub.key;
    a.job.winner_digest = digest;
    a.job.paid_at = now;
    emit!(SubmissionPassed { job: *me.key, submission: *sub.key, worker: a.worker.key(), seq: a.submission.seq, digest, reason: v.reason, score: v.score, units: v.units, output_hash: v.output_hash, payee: a.submission.payee });
    emit!(JobPaid { job: *me.key, submission: *sub.key, worker: a.worker.key(), reward: a.job.reward, mint: a.job.reward_mint, bonus, digest });
    Ok(())
}

/// Asks the verifier. It gets no signer and no account it could write to, and the runtime does not let it call back into this program.
fn ask<'info>(a: &Judge<'info>, rest: &[AccountInfo<'info>], witness: Vec<u8>) -> Result<VerdictV1> {
    let (job, s) = (&a.job, &a.submission);
    let mut data = Vec::with_capacity(8 + 7 * 32 + 16 + 8 + job.data().len() + witness.len());
    data.extend_from_slice(&VERDICT_V1);
    VerdictRequestV1 {
        job: job.key(),
        submission: s.key(),
        worker: s.worker,
        check_hash: job.check_hash,
        params_hash: job.params_hash,
        artifact_hash: s.artifact_hash,
        artifact_len: s.artifact_len,
        seed: s.seed,
        revealed_at: s.revealed_at,
        verdict_timeout_secs: job.verdict_timeout_secs,
        check_data: job.data().to_vec(),
        witness,
    }
    .serialize(&mut data)?;
    let mut infos = vec![job.to_account_info(), s.to_account_info()];
    infos.extend_from_slice(rest);
    let accounts = infos.iter().map(|i| AccountMeta::new_readonly(*i.key, false)).collect();
    infos.push(a.verifier.to_account_info());
    set_return_data(&[]);
    invoke(&Instruction { program_id: job.verifier, accounts, data }, &infos)?;
    let (from, answer) = get_return_data().ok_or(CoreError::VerifierMismatch)?;
    require!(from == job.verifier, CoreError::VerifierMismatch);
    require!(answer.len() == VerdictV1::LEN, CoreError::BadVerdict);
    let v = VerdictV1::try_from_slice(&answer).map_err(|_| CoreError::BadVerdict)?;
    require!(v.abi == ABI && [PENDING, PASS, FAIL].contains(&v.status), CoreError::BadVerdict);
    Ok(v)
}

/// The reward in tokens. The service amount goes along with it when its own destination cannot take it, so the vault always ends up empty and closed.
fn pay_tokens<'info>(a: &Judge<'info>, me: &AccountInfo<'info>) -> Result<()> {
    let coin = Coin::new(info(&a.mint), info(&a.token_program), info(&a.associated_token_program), a.system_program.to_account_info()).ok_or(ErrorCode::AccountNotEnoughKeys)?;
    let (vault, to, service, poster) = (need(&a.vault)?, need(&a.worker_token)?, need(&a.service_token)?, need(&a.poster)?);
    require_keys_eq!(*vault.key, coin.account_of(me.key), ErrorCode::ConstraintAssociated);
    require_keys_eq!(*to.key, coin.account_of(a.worker.key), ErrorCode::ConstraintAssociated);
    require_keys_eq!(*service.key, coin.account_of(a.service_dest.key), ErrorCode::ConstraintAssociated);
    let (nonce, bump) = (a.job.nonce.to_le_bytes(), [a.job.bump]);
    let seeds: [&[u8]; 4] = [b"job", a.job.poster.as_ref(), &nonce, &bump];
    coin.open(&a.caller, &to, &a.worker)?;
    if a.job.service_amount > 0 {
        coin.open(&a.caller, &service, &a.service_dest)?;
        if receives(&service, coin.mint.key) {
            coin.send(&vault, &service, me, a.job.service_amount, &seeds)?;
        }
    }
    coin.send(&vault, &to, me, balance(&vault, coin.mint.key).unwrap_or(0), &seeds)?;
    coin.close(&vault, &poster, me, &seeds)
}

/// A side payment is left out only when it could not arrive: at a program, or at an account it would leave below its rent.
fn can_receive(to: &AccountInfo, amount: u64) -> Result<bool> {
    Ok(!to.executable && to.lamports().saturating_add(amount) >= Rent::get()?.minimum_balance(to.data_len()))
}
