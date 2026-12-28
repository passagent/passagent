use crate::{errors::CoreError, state::*};
use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// Signs to show that it is an ordinary address somebody holds the key of.
    pub service_dest: Signer<'info>,
    #[account(init, payer = payer, space = Config::SIZE, seeds = [b"config"], bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: this program
    #[account(address = crate::ID)]
    pub program: UncheckedAccount<'info>,
    /// CHECK: compared with what the program account names, then read
    pub program_data: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}
pub fn initialize(ctx: Context<Initialize>, service_bps: u16, service_dest: Pubkey, authority: Pubkey) -> Result<()> {
    let a = ctx.accounts;
    require!(upgrade_authority(&a.program, &a.program_data) == Some(Some(a.payer.key())), CoreError::Unauthorized);
    require!(service_dest == a.service_dest.key(), CoreError::Unauthorized);
    require!(service_bps <= MAX_SERVICE_BPS, CoreError::InvalidAmount);
    a.config.set_inner(Config { version: 1, bump: ctx.bumps.config, authority, service_bps, service_dest, closed_at: 0, reserved: [0; 56] });
    Ok(())
}
/// Who can change a program of the upgradeable loader. The outer None: this is no such program, or `data` is not its data account.
pub fn upgrade_authority(program: &AccountInfo, data: &AccountInfo) -> Option<Option<Pubkey>> {
    if !program.executable || *program.owner != bpf_loader_upgradeable::ID || *data.owner != bpf_loader_upgradeable::ID {
        return None;
    }
    let (p, d) = (program.try_borrow_data().ok()?, data.try_borrow_data().ok()?);
    // the program account: tag 2, then the address of its data. The data account: tag 3, slot, flag, authority
    if p.len() < 36 || p[..4] != [2, 0, 0, 0] || p[4..36] != data.key.to_bytes() || d.len() < 45 || d[..4] != [3, 0, 0, 0] {
        return None;
    }
    Some((d[12] != 0).then(|| Pubkey::new_from_array(d[13..45].try_into().unwrap_or_default())))
}
/// Who can change this program, read from its own data account. None: nobody, or `data` is another account.
pub fn own_authority(data: &AccountInfo) -> Option<Pubkey> {
    if *data.owner != bpf_loader_upgradeable::ID || *data.key != Pubkey::find_program_address(&[crate::ID.as_ref()], &bpf_loader_upgradeable::ID).0 {
        return None;
    }
    let d = data.try_borrow_data().ok()?;
    if d.len() < 45 || d[..4] != [3, 0, 0, 0] || d[12] == 0 {
        return None;
    }
    Some(Pubkey::new_from_array(d[13..45].try_into().ok()?))
}

#[derive(Accounts)]
pub struct SetClosed<'info> {
    /// Whoever can change this program. Once nobody can, nobody can stop new jobs either.
    pub authority: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: its address is checked, then it is read
    pub program_data: UncheckedAccount<'info>,
}
pub fn set_closed(ctx: Context<SetClosed>, closed: bool) -> Result<()> {
    let a = ctx.accounts;
    require!(own_authority(&a.program_data) == Some(a.authority.key()), CoreError::Unauthorized);
    a.config.closed_at = match (closed, a.config.closed_at) {
        (false, _) => 0,
        // a second call does not start the time again
        (true, 0) => Clock::get()?.unix_timestamp,
        (true, since) => since,
    };
    Ok(())
}

#[derive(Accounts)]
pub struct SetConfig<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub new_service_dest: Option<Signer<'info>>,
}
pub fn set_config(ctx: Context<SetConfig>, service_bps: Option<u16>, service_dest: Option<Pubkey>, authority: Option<Pubkey>) -> Result<()> {
    let c = &mut ctx.accounts.config;
    require!(c.authority == ctx.accounts.authority.key(), CoreError::Unauthorized);
    if let Some(bps) = service_bps {
        require!(bps <= MAX_SERVICE_BPS, CoreError::InvalidAmount);
        c.service_bps = bps;
    }
    if let Some(dest) = service_dest {
        require!(ctx.accounts.new_service_dest.as_ref().is_some_and(|s| s.key() == dest), CoreError::Unauthorized);
        c.service_dest = dest;
    }
    if let Some(next) = authority {
        c.authority = next;
    }
    Ok(())
}
