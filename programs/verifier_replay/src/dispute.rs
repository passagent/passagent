//! Votes on two claims that disagree, and what follows for the bonds. DESIGN.md section 6.2, `vote` to `close_attestation`.
use crate::{
    bond::{coin_of, purse},
    errors::ReplayError,
    events::*,
    state::*,
};
use anchor_lang::prelude::*;
use escrow_core::{state::REVEALED, Submission};
use verdict_abi::{
    coin::{balance, Coin},
    move_lamports,
};

#[derive(Accounts)]
pub struct CastVote<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [b"runner", pool.key().as_ref(), authority.key().as_ref()], bump = runner.bump)]
    pub runner: Box<Account<'info, Runner>>,
    #[account(mut, seeds = [b"att", submission.key().as_ref()], bump = attestation.bump)]
    pub attestation: Box<Account<'info, Attestation>>,
    #[account(init_if_needed, payer = authority, space = Vote::SIZE, seeds = [b"vote", attestation.key().as_ref(), &attestation.round.to_le_bytes(), runner.key().as_ref()], bump)]
    pub vote: Box<Account<'info, Vote>>,
    pub submission: Box<Account<'info, Submission>>,
    pub system_program: Program<'info, System>,
}
pub fn vote(ctx: Context<CastVote>, side: u8) -> Result<()> {
    let a = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let t = &mut a.attestation;
    require!(t.pool == a.pool.key(), ReplayError::PoolMismatch);
    require!(t.submission_commit_slot == a.submission.commit_slot, ReplayError::AttestationMismatch);
    require!(t.state == CHALLENGED, ReplayError::WrongState);
    require!(now < t.vote_ends_at, ReplayError::VoteWindowClosed);
    require!(a.vote.version == 0, ReplayError::AlreadyVoted);
    let me = a.runner.key();
    require!(t.proposed.runner != me && t.challenge.runner != me, ReplayError::PartyCannotVote);
    require!(a.runner.free() >= a.pool.lock_amount, ReplayError::BondTooLow);
    let weight = a.runner.bonded;
    let count = match side {
        SIDE_PROPOSED => &mut t.votes_proposed,
        SIDE_CHALLENGE => &mut t.votes_challenge,
        SIDE_NEITHER => &mut t.votes_neither,
        _ => return err!(ReplayError::InvalidClaim),
    };
    *count = count.checked_add(weight).ok_or(ProgramError::ArithmeticOverflow)?;
    t.voters += 1;
    a.runner.locked += a.pool.lock_amount;
    a.runner.votes += 1;
    a.runner.last_active = now;
    a.vote.set_inner(Vote { version: 1, bump: ctx.bumps.vote, side, reserved0: 0, attestation: t.key(), runner: me, round: t.round, weight, reserved: [0; 8] });
    emit!(VerdictVoted { submission: t.submission, job: t.job, pool: t.pool, runner: a.authority.key(), round: t.round, side, weight });
    Ok(())
}

#[derive(Accounts)]
pub struct Resolve<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(address = attestation.pool)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub attestation: Box<Account<'info, Attestation>>,
    /// CHECK: compared with the record once its state is known
    #[account(mut)]
    pub proposer: UncheckedAccount<'info>,
    /// CHECK: compared with the record once its state is known
    #[account(mut)]
    pub challenger: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: the bond mint of the pool
    pub mint: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the proposer's runner account
    #[account(mut)]
    pub proposer_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the challenger's runner account
    #[account(mut)]
    pub challenger_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the record
    #[account(mut)]
    pub pot_token: Option<UncheckedAccount<'info>>,
    /// CHECK: one of the two token programs
    pub token_program: Option<UncheckedAccount<'info>>,
    /// CHECK: its address is checked
    pub associated_token_program: Option<UncheckedAccount<'info>>,
}
pub fn resolve<'info>(ctx: Context<'info, Resolve<'info>>) -> Result<()> {
    let a = ctx.accounts;
    let t = &a.attestation;
    require!(t.state == CHALLENGED, ReplayError::WrongState);
    require!(Clock::get()?.unix_timestamp >= t.vote_ends_at, ReplayError::VoteWindowOpen);
    require_keys_eq!(a.proposer.key(), t.proposed.runner, ReplayError::AttestationMismatch);
    require_keys_eq!(a.challenger.key(), t.challenge.runner, ReplayError::AttestationMismatch);
    let mut proposer = Box::new(Account::<Runner>::try_from(&a.proposer)?);
    let mut challenger = Box::new(Account::<Runner>::try_from(&a.challenger)?);
    let coin = coin_of(&a.pool, &a.mint, &a.token_program, &a.associated_token_program, &a.system_program)?;
    let lock = a.pool.lock_amount;
    let pot_owner = a.attestation.to_account_info();

    let (p, c, n) = (t.votes_proposed, t.votes_challenge, t.votes_neither);
    let quorum = p as u128 + c as u128 + n as u128 >= a.pool.quorum_weight as u128;
    let (side, weight, outcome) = match quorum {
        true if p > c && p > n => (SIDE_PROPOSED, p, PROPOSED_STANDS),
        true if c > p && c > n => (SIDE_CHALLENGE, c, CHALLENGE_WINS),
        true if n > p && n > c => (SIDE_NEITHER, n, BOTH_WRONG),
        _ => (0, 0, UNDECIDED),
    };
    let mut pot = 0;
    match side {
        SIDE_PROPOSED | SIDE_CHALLENGE => {
            let (winner, loser, winner_token, loser_token) = if side == SIDE_PROPOSED { (&mut proposer, &mut challenger, &a.proposer_token, &a.challenger_token) } else { (&mut challenger, &mut proposer, &a.challenger_token, &a.proposer_token) };
            let to_party = (lock as u128 * a.pool.slash_to_party_bps as u128 / 10_000) as u64;
            pot = lock - to_party;
            pay(&coin, &a.caller, loser, loser_token, &winner.to_account_info(), winner_token, to_party)?;
            pay(&coin, &a.caller, loser, loser_token, &pot_owner, &a.pot_token, pot)?;
            loser.slash(lock);
            loser.disputes_lost += 1;
            winner.unlock(lock);
            winner.bonded += to_party;
            winner.disputes_won += 1;
        }
        SIDE_NEITHER => {
            pay(&coin, &a.caller, &proposer, &a.proposer_token, &pot_owner, &a.pot_token, lock)?;
            pay(&coin, &a.caller, &challenger, &a.challenger_token, &pot_owner, &a.pot_token, lock)?;
            for r in [&mut proposer, &mut challenger] {
                r.slash(lock);
                r.disputes_lost += 1;
                pot += lock;
            }
        }
        _ => {
            proposer.unlock(lock);
            challenger.unlock(lock);
        }
    }
    proposer.exit(&crate::ID)?;
    challenger.exit(&crate::ID)?;

    let t = &mut a.attestation;
    let round = t.round;
    t.final_side = side;
    t.slash_pot = pot;
    t.winning_weight = weight;
    t.locks_released = PROPOSER_FREE | CHALLENGER_FREE;
    let mut final_digest = [0; 32];
    if side == SIDE_PROPOSED || side == SIDE_CHALLENGE {
        t.state = FINAL;
        t.outcome = outcome;
        final_digest = if side == SIDE_PROPOSED { t.proposed.digest } else { t.challenge.digest };
    } else {
        t.state = NONE;
        t.outcome = 0;
        t.proposed = Claim::default();
        t.challenge = Claim::default();
        (t.challenge_ends_at, t.vote_ends_at) = (0, 0);
        t.round += 1;
    }
    emit!(VerdictResolved { submission: t.submission, job: t.job, pool: t.pool, round, outcome, final_digest });
    Ok(())
}
/// Takes bond out of a runner account and brings it to another account of this program.
fn pay<'info>(coin: &Option<Coin<'info>>, payer: &AccountInfo<'info>, from: &Account<'info, Runner>, from_token: &Option<UncheckedAccount<'info>>, to: &AccountInfo<'info>, to_token: &Option<UncheckedAccount<'info>>, amount: u64) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let me = from.to_account_info();
    let Some(coin) = coin else { return move_lamports(&me, to, amount) };
    let (source, target) = (purse(coin, from_token, me.key)?, purse(coin, to_token, to.key)?);
    coin.open(payer, &target, to)?;
    let bump = [from.bump];
    coin.send(&source, &target, &me, amount, &[b"runner", from.pool.as_ref(), from.authority.as_ref(), &bump])
}

#[derive(Accounts)]
pub struct SettleVote<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(address = attestation.pool)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub attestation: Box<Account<'info, Attestation>>,
    #[account(mut, has_one = attestation @ ReplayError::AttestationMismatch)]
    pub vote: Box<Account<'info, Vote>>,
    #[account(mut, address = vote.runner)]
    pub runner: Box<Account<'info, Runner>>,
    /// CHECK: the authority of the voter, who gets the rent of the vote back
    #[account(mut, address = runner.authority)]
    pub voter: UncheckedAccount<'info>,
    /// CHECK: runner account of the party that won. Read only when this vote lost to it
    #[account(mut)]
    pub winner: UncheckedAccount<'info>,
    /// CHECK: its authority. The runner account has to derive from it
    #[account(mut)]
    pub winner_authority: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: the bond mint of the pool
    pub mint: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the voter's runner account
    #[account(mut)]
    pub runner_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the winner's runner account
    #[account(mut)]
    pub winner_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the winner's authority
    #[account(mut)]
    pub winner_authority_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the record
    #[account(mut)]
    pub pot_token: Option<UncheckedAccount<'info>>,
    /// CHECK: one of the two token programs
    pub token_program: Option<UncheckedAccount<'info>>,
    /// CHECK: its address is checked
    pub associated_token_program: Option<UncheckedAccount<'info>>,
}
pub fn settle_vote<'info>(ctx: Context<'info, SettleVote<'info>>) -> Result<()> {
    let a = ctx.accounts;
    let (t, v) = (&a.attestation, &a.vote);
    // a round that gave a verdict keeps its number, one that did not has already moved on to the next
    require!((t.state == FINAL && v.round == t.round) || (t.state == NONE && v.round + 1 == t.round), ReplayError::NotResolved);
    let coin = coin_of(&a.pool, &a.mint, &a.token_program, &a.associated_token_program, &a.system_program)?;
    let lock = a.pool.lock_amount;
    let me = t.to_account_info();

    if t.final_side != 0 && v.side == t.final_side {
        let share = (t.slash_pot as u128 * v.weight as u128 / t.winning_weight.max(1) as u128) as u64;
        if share > 0 {
            match &coin {
                None => move_lamports(&me, &a.runner.to_account_info(), share)?,
                Some(coin) => coin.send(&purse(coin, &a.pot_token, me.key)?, &purse(coin, &a.runner_token, &a.runner.key())?, &me, share, &[b"att", t.submission.as_ref(), &[t.bump]])?,
            }
        }
        a.runner.unlock(lock);
        a.runner.bonded += share;
    } else if (t.final_side == SIDE_PROPOSED || t.final_side == SIDE_CHALLENGE) && v.side != SIDE_NEITHER {
        let won = if t.final_side == SIDE_PROPOSED { t.proposed.runner } else { t.challenge.runner };
        let derived = Pubkey::find_program_address(&[b"runner", t.pool.as_ref(), a.winner_authority.key.as_ref()], &crate::ID).0;
        require!(a.winner.key() == won && derived == won, ReplayError::AttestationMismatch);
        if *a.winner.owner == crate::ID && !a.winner.data_is_empty() {
            pay(&coin, &a.caller, &a.runner, &a.runner_token, &a.winner, &a.winner_token, lock)?;
            let mut w = Box::new(Account::<Runner>::try_from(&a.winner)?);
            w.bonded += lock;
            w.exit(&crate::ID)?;
        } else {
            pay(&coin, &a.caller, &a.runner, &a.runner_token, &a.winner_authority, &a.winner_authority_token, lock)?;
        }
        a.runner.slash(lock);
    } else {
        a.runner.unlock(lock);
    }
    a.attestation.votes_settled += 1;
    a.vote.close(a.voter.to_account_info())
}

#[derive(Accounts)]
pub struct CloseAttestation<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(mut)]
    pub attestation: Box<Account<'info, Attestation>>,
    /// CHECK: who paid for the record
    #[account(mut, address = attestation.rent_payer)]
    pub rent_payer: UncheckedAccount<'info>,
    /// CHECK: the address the record names. It may be closed, or hold a later submission
    #[account(address = attestation.submission @ ReplayError::AttestationMismatch)]
    pub submission: UncheckedAccount<'info>,
    #[account(address = attestation.pool)]
    pub pool: Box<Account<'info, Pool>>,
    pub system_program: Program<'info, System>,
    /// CHECK: the bond mint of the pool
    pub mint: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of the record
    #[account(mut)]
    pub pot_token: Option<UncheckedAccount<'info>>,
    /// CHECK: associated token account of whoever paid for the record
    #[account(mut)]
    pub rent_payer_token: Option<UncheckedAccount<'info>>,
    /// CHECK: one of the two token programs
    pub token_program: Option<UncheckedAccount<'info>>,
    /// CHECK: its address is checked
    pub associated_token_program: Option<UncheckedAccount<'info>>,
}
pub fn close_attestation(ctx: Context<CloseAttestation>) -> Result<()> {
    let a = ctx.accounts;
    let t = &a.attestation;
    let needed = *a.submission.owner == escrow_core::ID && Submission::try_deserialize(&mut &a.submission.try_borrow_data()?[..]).is_ok_and(|s| s.state == REVEALED && s.commit_slot == t.submission_commit_slot);
    require!(!needed && t.parties_free() && (t.state == NONE || t.state == FINAL), ReplayError::WrongState);
    require!(t.votes_settled == t.voters, ReplayError::VotesUnsettled);
    if let Some(coin) = coin_of(&a.pool, &a.mint, &a.token_program, &a.associated_token_program, &a.system_program)? {
        let me = t.to_account_info();
        let pot = purse(&coin, &a.pot_token, me.key)?;
        if !pot.data_is_empty() {
            let bump = [t.bump];
            let seeds: [&[u8]; 3] = [b"att", t.submission.as_ref(), &bump];
            let left = balance(&pot, coin.mint.key).unwrap_or(0);
            if left > 0 {
                let to = purse(&coin, &a.rent_payer_token, a.rent_payer.key)?;
                coin.open(&a.caller, &to, &a.rent_payer)?;
                coin.send(&pot, &to, &me, left, &seeds)?;
            }
            coin.close(&pot, &a.rent_payer, &me, &seeds)?;
        }
    }
    a.attestation.close(a.rent_payer.to_account_info())
}
