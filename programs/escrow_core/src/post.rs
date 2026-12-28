//! What a poster does: lock, and get back what nobody earned.
use crate::{
    errors::CoreError,
    events::*,
    setup::{own_authority, upgrade_authority},
    state::*,
};
use anchor_lang::prelude::*;
use anchor_lang::system_program;
use verdict_abi::{
    coin::{balance, mint_accepted, Coin},
    ABI, NATIVE,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateJobArgs {
    pub nonce: u64,
    pub reward: u64,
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

#[derive(Accounts)]
#[instruction(args: CreateJobArgs)]
pub struct CreateJob<'info> {
    #[account(mut)]
    pub poster: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = poster, space = Job::SIZE, seeds = [b"job", poster.key().as_ref(), &args.nonce.to_le_bytes()], bump)]
    pub job: Box<Account<'info, Job>>,
    /// CHECK: has to be a program nobody can change, or nobody but whoever can change this one
    pub verifier: UncheckedAccount<'info>,
    /// CHECK: compared with what the program account names, then read
    pub verifier_program_data: UncheckedAccount<'info>,
    /// CHECK: data account of this program, read when the verifier can still be changed
    pub core_program_data: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: checked against the rule for reward mints
    pub mint: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the job
    #[account(mut)]
    pub vault: Option<UncheckedAccount<'info>>,
    /// CHECK: the token program checks it
    #[account(mut)]
    pub poster_token: Option<UncheckedAccount<'info>>,
    /// CHECK: one of the two token programs
    pub token_program: Option<UncheckedAccount<'info>>,
    /// CHECK: its address is checked
    pub associated_token_program: Option<UncheckedAccount<'info>>,
}

pub fn create_job(ctx: Context<CreateJob>, args: CreateJobArgs) -> Result<()> {
    let a = ctx.accounts;
    let clock = Clock::get()?;
    let now = clock.unix_timestamp;

    require!(a.config.closed_at == 0, CoreError::Closed);
    require!(args.reward > 0, CoreError::InvalidAmount);
    let service_amount = u64::try_from(args.reward as u128 * a.config.service_bps as u128 / 10_000).map_err(|_| CoreError::InvalidAmount)?;
    let locked = args.reward.checked_add(service_amount).ok_or(CoreError::InvalidAmount)?;
    let lead = args.deadline.checked_sub(now).ok_or(CoreError::InvalidDeadline)?;
    require!((MIN_DEADLINE_SECS..=MAX_DEADLINE_SECS).contains(&lead), CoreError::InvalidDeadline);
    require!((MIN_VERDICT_TIMEOUT_SECS..=MAX_VERDICT_TIMEOUT_SECS).contains(&args.verdict_timeout_secs), CoreError::InvalidTimeout);
    require!(args.commit_deposit >= args.verify_pay && args.commit_deposit >= MIN_COMMIT_DEPOSIT, CoreError::DepositTooSmall);
    require!(args.check_data.len() <= MAX_CHECK_DATA, CoreError::CheckDataTooLong);
    match upgrade_authority(&a.verifier, &a.verifier_program_data) {
        None => return err!(CoreError::VerifierNotProgram),
        Some(None) => {}
        // Whoever can change this program can already do all that a verifier could, so the same key may hold both. When this program is final, only
        // final verifiers are left.
        by => require!(by == Some(own_authority(&a.core_program_data)), CoreError::VerifierNotImmutable),
    }

    let mut lamports = args.verify_pay;
    let reward_mint = match &a.mint {
        None => {
            lamports = lamports.checked_add(locked).ok_or(CoreError::InvalidAmount)?;
            NATIVE
        }
        Some(mint) => {
            require!(mint_accepted(mint), CoreError::MintNotAccepted);
            let coin = Coin::new(Some(mint.to_account_info()), info(&a.token_program), info(&a.associated_token_program), a.system_program.to_account_info()).ok_or(CoreError::MintNotAccepted)?;
            let (vault, from) = (need(&a.vault)?, need(&a.poster_token)?);
            require_keys_eq!(*vault.key, coin.account_of(&a.job.key()), ErrorCode::ConstraintAssociated);
            coin.open(&a.poster, &vault, &a.job.to_account_info())?;
            coin.send(&from, &vault, &a.poster, locked, &[])?;
            require!(balance(&vault, mint.key).unwrap_or(0) >= locked, CoreError::InvalidAmount);
            mint.key()
        }
    };
    if lamports > 0 {
        system_program::transfer(CpiContext::new(system_program::ID, system_program::Transfer { from: a.poster.to_account_info(), to: a.job.to_account_info() }), lamports)?;
    }

    let mut check_data = [0; MAX_CHECK_DATA];
    check_data[..args.check_data.len()].copy_from_slice(&args.check_data);
    a.job.set_inner(Job {
        version: 1,
        bump: ctx.bumps.job,
        state: OPEN,
        verifier_abi: ABI,
        poster: a.poster.key(),
        nonce: args.nonce,
        verifier: a.verifier.key(),
        reward_mint,
        reward: args.reward,
        service_amount,
        verify_pay: args.verify_pay,
        commit_deposit: args.commit_deposit,
        bonus: 0,
        created_at: now,
        created_slot: clock.slot,
        deadline: args.deadline,
        verdict_timeout_secs: args.verdict_timeout_secs,
        max_artifact_len: args.max_artifact_len,
        commit_count: 0,
        head_seq: 0,
        check_hash: args.check_hash,
        params_hash: args.params_hash,
        meta_hash: args.meta_hash,
        parent: args.parent,
        check_data_len: args.check_data.len() as u8,
        check_data,
        winner: NATIVE,
        winner_digest: [0; 32],
        paid_at: 0,
        only_worker: args.only_worker,
        head_since: now,
        reserved: [0; 11],
    });
    emit!(JobCreated {
        job: a.job.key(),
        poster: a.poster.key(),
        nonce: args.nonce,
        created_slot: clock.slot,
        verifier: a.verifier.key(),
        reward_mint,
        reward: args.reward,
        service_amount,
        verify_pay: args.verify_pay,
        commit_deposit: args.commit_deposit,
        deadline: args.deadline,
        verdict_timeout_secs: args.verdict_timeout_secs,
        max_artifact_len: args.max_artifact_len,
        check_hash: args.check_hash,
        params_hash: args.params_hash,
        meta_hash: args.meta_hash,
        parent: args.parent,
        only_worker: args.only_worker,
        check_data: args.check_data,
    });
    Ok(())
}
pub(crate) fn info<'info>(a: &Option<UncheckedAccount<'info>>) -> Option<AccountInfo<'info>> {
    a.as_ref().map(|x| x.to_account_info())
}
pub(crate) fn need<'info>(a: &Option<UncheckedAccount<'info>>) -> Result<AccountInfo<'info>> {
    info(a).ok_or_else(|| error!(ErrorCode::AccountNotEnoughKeys))
}

#[derive(Accounts)]
pub struct Refund<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(mut)]
    pub job: Box<Account<'info, Job>>,
    /// CHECK: the poster of the job
    #[account(mut, address = job.poster)]
    pub poster: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: the mint of the job
    #[account(address = job.reward_mint)]
    pub mint: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the job
    #[account(mut)]
    pub vault: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the poster
    #[account(mut)]
    pub poster_token: Option<UncheckedAccount<'info>>,
    /// CHECK: one of the two token programs
    pub token_program: Option<UncheckedAccount<'info>>,
    /// CHECK: its address is checked
    pub associated_token_program: Option<UncheckedAccount<'info>>,
}
pub fn refund(ctx: Context<Refund>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.job.state == OPEN, CoreError::JobNotOpen);
    require!(Clock::get()?.unix_timestamp > a.job.deadline, CoreError::DeadlineNotReached);
    require!(a.job.head_seq == a.job.commit_count, CoreError::LiveSubmissions);

    if a.job.reward_mint != NATIVE {
        let coin = Coin::new(info(&a.mint), info(&a.token_program), info(&a.associated_token_program), a.system_program.to_account_info()).ok_or(ErrorCode::AccountNotEnoughKeys)?;
        let (vault, to) = (need(&a.vault)?, need(&a.poster_token)?);
        let me = a.job.to_account_info();
        require_keys_eq!(*vault.key, coin.account_of(me.key), ErrorCode::ConstraintAssociated);
        require_keys_eq!(*to.key, coin.account_of(a.poster.key), ErrorCode::ConstraintAssociated);
        coin.open(&a.caller, &to, &a.poster)?;
        let (nonce, bump) = (a.job.nonce.to_le_bytes(), [a.job.bump]);
        let seeds: [&[u8]; 4] = [b"job", a.job.poster.as_ref(), &nonce, &bump];
        coin.send(&vault, &to, &me, balance(&vault, coin.mint.key).unwrap_or(0), &seeds)?;
        coin.close(&vault, &a.poster, &me, &seeds)?;
    }
    a.job.state = REFUNDED;
    emit!(JobReturned { job: a.job.key(), poster: a.poster.key(), reward: a.job.reward, mint: a.job.reward_mint, bonus: a.job.bonus });
    a.job.close(a.poster.to_account_info())
}

#[derive(Accounts)]
pub struct CloseJob<'info> {
    pub caller: Signer<'info>,
    /// CHECK: the poster of the job
    #[account(mut, address = job.poster)]
    pub poster: UncheckedAccount<'info>,
    #[account(mut)]
    pub job: Box<Account<'info, Job>>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}
pub fn close_job(ctx: Context<CloseJob>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.job.state == PAID, CoreError::NotTerminal);
    // the poster decides when, because another program may still want to read what a paid job says; that ends with the service
    require!(a.caller.key() == a.job.poster || a.config.closed_at != 0, CoreError::Unauthorized);
    emit!(JobClosed { job: a.job.key(), returned: a.job.get_lamports() });
    a.job.close(a.poster.to_account_info())
}
