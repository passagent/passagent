//! Pools and the bonds of their runners.
use crate::{errors::ReplayError, events::*, state::*};
use anchor_lang::prelude::*;
use anchor_lang::system_program;
use verdict_abi::{
    coin::{balance, mint_accepted, Coin},
    move_lamports, NATIVE,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreatePoolArgs {
    pub nonce: u64,
    pub slash_to_party_bps: u16,
    pub lock_amount: u64,
    pub challenge_secs: u32,
    pub vote_secs: u32,
    pub unbond_delay_secs: u32,
    pub quorum_weight: u64,
    pub max_fuel: u64,
    pub engine_id: [u8; 32],
}
#[derive(Accounts)]
#[instruction(args: CreatePoolArgs)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(init, payer = creator, space = Pool::SIZE, seeds = [b"pool", creator.key().as_ref(), &args.nonce.to_le_bytes()], bump)]
    pub pool: Box<Account<'info, Pool>>,
    pub system_program: Program<'info, System>,
    /// CHECK: checked against the rule for mints. Left out: SOL
    pub mint: Option<UncheckedAccount<'info>>,
}
pub fn create_pool(ctx: Context<CreatePool>, p: CreatePoolArgs) -> Result<()> {
    let a = ctx.accounts;
    let ok = p.slash_to_party_bps <= 10_000
        && p.lock_amount > 0
        && p.max_fuel > 0
        && (60..=86_400).contains(&p.challenge_secs)
        && (300..=259_200).contains(&p.vote_secs)
        && p.unbond_delay_secs >= p.challenge_secs + p.vote_secs
        && p.quorum_weight >= p.lock_amount;
    require!(ok, ReplayError::InvalidPool);
    let bond_mint = match &a.mint {
        Some(m) => {
            require!(mint_accepted(m), ReplayError::MintNotAccepted);
            m.key()
        }
        None => NATIVE,
    };
    a.pool.set_inner(Pool {
        version: 1,
        bump: ctx.bumps.pool,
        slash_to_party_bps: p.slash_to_party_bps,
        creator: a.creator.key(),
        nonce: p.nonce,
        bond_mint,
        lock_amount: p.lock_amount,
        challenge_secs: p.challenge_secs,
        vote_secs: p.vote_secs,
        unbond_delay_secs: p.unbond_delay_secs,
        quorum_weight: p.quorum_weight,
        max_fuel: p.max_fuel,
        engine_id: p.engine_id,
        created_at: Clock::get()?.unix_timestamp,
        reserved: [0; 48],
    });
    emit!(PoolCreated {
        pool: a.pool.key(),
        creator: a.creator.key(),
        bond_mint,
        lock_amount: p.lock_amount,
        challenge_secs: p.challenge_secs,
        vote_secs: p.vote_secs,
        unbond_delay_secs: p.unbond_delay_secs,
        quorum_weight: p.quorum_weight,
        max_fuel: p.max_fuel,
        engine_id: p.engine_id,
        slash_to_party_bps: p.slash_to_party_bps,
    });
    Ok(())
}

/// The token accounts a pool with a bond in tokens needs. For a SOL pool there is no coin, and bonds are lamports of the accounts themselves.
pub fn coin_of<'info>(pool: &Pool, mint: &Option<UncheckedAccount<'info>>, program: &Option<UncheckedAccount<'info>>, ata: &Option<UncheckedAccount<'info>>, system: &Program<'info, System>) -> Result<Option<Coin<'info>>> {
    if pool.bond_mint == NATIVE {
        return Ok(None);
    }
    let info = |a: &Option<UncheckedAccount<'info>>| a.as_ref().map(|x| x.to_account_info());
    let coin = Coin::new(info(mint), info(program), info(ata), system.to_account_info()).ok_or(ErrorCode::AccountNotEnoughKeys)?;
    require_keys_eq!(*coin.mint.key, pool.bond_mint, ErrorCode::ConstraintAddress);
    Ok(Some(coin))
}
/// The associated token account of `owner`, which has to be the one passed.
pub fn purse<'info>(coin: &Coin<'info>, account: &Option<UncheckedAccount<'info>>, owner: &Pubkey) -> Result<AccountInfo<'info>> {
    let a = account.as_ref().ok_or(ErrorCode::AccountNotEnoughKeys)?.to_account_info();
    require_keys_eq!(*a.key, coin.account_of(owner), ErrorCode::ConstraintAssociated);
    Ok(a)
}

#[derive(Accounts)]
pub struct Bond<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub pool: Box<Account<'info, Pool>>,
    #[account(init_if_needed, payer = authority, space = Runner::SIZE, seeds = [b"runner", pool.key().as_ref(), authority.key().as_ref()], bump)]
    pub runner: Box<Account<'info, Runner>>,
    #[account(seeds = [b"config"], bump = core_config.bump, seeds::program = escrow_core::ID)]
    pub core_config: Box<Account<'info, escrow_core::Config>>,
    pub system_program: Program<'info, System>,
    /// CHECK: the bond mint of the pool
    pub mint: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the authority
    #[account(mut)]
    pub authority_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the runner account
    #[account(mut)]
    pub runner_token: Option<UncheckedAccount<'info>>,
    /// CHECK: one of the two token programs
    pub token_program: Option<UncheckedAccount<'info>>,
    /// CHECK: its address is checked
    pub associated_token_program: Option<UncheckedAccount<'info>>,
}
pub fn bond(ctx: Context<Bond>, amount: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(!a.core_config.over(Clock::get()?.unix_timestamp), ReplayError::Closed);
    require!(amount > 0, ReplayError::BondTooLow);
    match coin_of(&a.pool, &a.mint, &a.token_program, &a.associated_token_program, &a.system_program)? {
        None => system_program::transfer(CpiContext::new(system_program::ID, system_program::Transfer { from: a.authority.to_account_info(), to: a.runner.to_account_info() }), amount)?,
        Some(coin) => {
            let (from, to) = (purse(&coin, &a.authority_token, a.authority.key)?, purse(&coin, &a.runner_token, &a.runner.key())?);
            coin.open(&a.authority, &to, &a.runner.to_account_info())?;
            coin.send(&from, &to, &a.authority, amount, &[])?;
        }
    }
    let r = &mut a.runner;
    if r.version == 0 {
        r.version = 1;
        r.bump = ctx.bumps.runner;
        r.pool = a.pool.key();
        r.authority = a.authority.key();
    }
    r.bonded = r.bonded.checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
    r.last_active = Clock::get()?.unix_timestamp;
    emit!(RunnerBonded { pool: r.pool, runner: r.key(), authority: r.authority, amount });
    Ok(())
}

#[derive(Accounts)]
pub struct RequestUnbond<'info> {
    pub authority: Signer<'info>,
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [b"runner", pool.key().as_ref(), authority.key().as_ref()], bump = runner.bump)]
    pub runner: Box<Account<'info, Runner>>,
}
pub fn request_unbond(ctx: Context<RequestUnbond>, amount: u64) -> Result<()> {
    let (pool, r) = (&ctx.accounts.pool, &mut ctx.accounts.runner);
    let now = Clock::get()?.unix_timestamp;
    require!(amount > 0 && amount <= r.free(), ReplayError::BondLocked);
    r.bonded -= amount;
    r.unbonding = r.unbonding.checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
    r.unbond_at = now + pool.unbond_delay_secs as i64;
    r.last_active = now;
    emit!(RunnerUnbonding { pool: r.pool, runner: r.key(), authority: r.authority, amount, available_at: r.unbond_at });
    Ok(())
}

#[derive(Accounts)]
pub struct Retire<'info> {
    pub caller: Signer<'info>,
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [b"runner", pool.key().as_ref(), runner.authority.as_ref()], bump = runner.bump)]
    pub runner: Box<Account<'info, Runner>>,
    #[account(seeds = [b"config"], bump = core_config.bump, seeds::program = escrow_core::ID)]
    pub core_config: Box<Account<'info, escrow_core::Config>>,
}
/// The return of a bond whose owner does not come for it. Only after the end, when no job can need the bond any more.
pub fn retire(ctx: Context<Retire>) -> Result<()> {
    let (pool, r) = (&ctx.accounts.pool, &mut ctx.accounts.runner);
    let (now, amount) = (Clock::get()?.unix_timestamp, r.free());
    require!(ctx.accounts.core_config.over(now), ReplayError::NotClosed);
    require!(amount > 0, ReplayError::BondLocked);
    r.bonded -= amount;
    r.unbonding = r.unbonding.checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
    r.unbond_at = now + pool.unbond_delay_secs as i64;
    emit!(RunnerUnbonding { pool: r.pool, runner: r.key(), authority: r.authority, amount, available_at: r.unbond_at });
    Ok(())
}

/// Anyone can send these two: the runner has asked for its bond already, and everything goes to its authority.
#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    /// CHECK: the runner account is derived from it
    #[account(mut)]
    pub authority: UncheckedAccount<'info>,
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [b"runner", pool.key().as_ref(), authority.key().as_ref()], bump = runner.bump)]
    pub runner: Box<Account<'info, Runner>>,
    pub system_program: Program<'info, System>,
    /// CHECK: the bond mint of the pool
    pub mint: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the authority
    #[account(mut)]
    pub authority_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the runner account
    #[account(mut)]
    pub runner_token: Option<UncheckedAccount<'info>>,
    /// CHECK: one of the two token programs
    pub token_program: Option<UncheckedAccount<'info>>,
    /// CHECK: its address is checked
    pub associated_token_program: Option<UncheckedAccount<'info>>,
}
impl<'info> Withdraw<'info> {
    /// Sends tokens of the runner account to its authority. `None` sends all there are and closes the token account.
    fn send(&self, coin: &Coin<'info>, amount: Option<u64>) -> Result<()> {
        let me = self.runner.to_account_info();
        let (from, to) = (purse(coin, &self.runner_token, me.key)?, purse(coin, &self.authority_token, self.authority.key)?);
        let bump = [self.runner.bump];
        let (pool, authority) = (self.pool.key(), self.authority.key());
        let seeds: [&[u8]; 4] = [b"runner", pool.as_ref(), authority.as_ref(), &bump];
        let all = balance(&from, coin.mint.key).unwrap_or(0);
        let amount_now = amount.unwrap_or(all);
        if amount_now > 0 {
            coin.open(&self.caller, &to, &self.authority)?;
            coin.send(&from, &to, &me, amount_now, &seeds)?;
        }
        if amount.is_none() && !from.data_is_empty() {
            coin.close(&from, &self.authority, &me, &seeds)?;
        }
        Ok(())
    }
}
pub fn withdraw(ctx: Context<Withdraw>) -> Result<()> {
    let a = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let amount = a.runner.unbonding;
    require!(amount > 0 && now >= a.runner.unbond_at, ReplayError::UnbondNotReady);
    match coin_of(&a.pool, &a.mint, &a.token_program, &a.associated_token_program, &a.system_program)? {
        None => move_lamports(&a.runner.to_account_info(), &a.authority, amount)?,
        Some(coin) => a.send(&coin, Some(amount))?,
    }
    let r = &mut a.runner;
    r.unbonding = 0;
    r.unbond_at = 0;
    if a.caller.key() == r.authority {
        r.last_active = now;
    }
    emit!(RunnerWithdrawn { pool: r.pool, runner: r.key(), authority: r.authority, amount });
    Ok(())
}
pub fn close_runner(ctx: Context<Withdraw>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.runner.bonded == 0 && a.runner.locked == 0 && a.runner.unbonding == 0, ReplayError::BondLocked);
    if let Some(coin) = coin_of(&a.pool, &a.mint, &a.token_program, &a.associated_token_program, &a.system_program)? {
        a.send(&coin, None)?;
    }
    a.runner.close(a.authority.to_account_info())
}
