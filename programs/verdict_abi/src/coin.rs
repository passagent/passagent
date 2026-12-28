//! Tokens: which mints are accepted, and the few calls to the token programs that are needed.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::Instruction, program::invoke_signed};

pub const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const ATA: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/// Extensions a mint may carry: close authority, interest display, metadata, groups and their pointers, scaled display.
/// Everything else can take a cut, freeze, hook into or empty an account that holds somebody's money. So can what is not known here.
const ALLOWED: [u16; 9] = [3, 10, 18, 19, 20, 21, 22, 23, 25];
const ACCOUNT_TYPE_AT: usize = 165;
const MEMO_REQUIRED: u16 = 8;

/// Calls `f` for every extension until it says stop. False when the list cannot be read.
fn extensions(data: &[u8], mut f: impl FnMut(u16, &[u8]) -> bool) -> bool {
    let mut at = ACCOUNT_TYPE_AT + 1;
    while at + 4 <= data.len() {
        let kind = u16::from_le_bytes([data[at], data[at + 1]]);
        if kind == 0 {
            return true;
        }
        let end = at + 4 + u16::from_le_bytes([data[at + 2], data[at + 3]]) as usize;
        if end > data.len() {
            return false;
        }
        if !f(kind, &data[at + 4..end]) {
            return false;
        }
        at = end;
    }
    true
}
/// DESIGN.md section 4.7.
pub fn mint_accepted(mint: &AccountInfo) -> bool {
    let Ok(d) = mint.try_borrow_data() else { return false };
    if d.len() < 82 || d[45] != 1 {
        return false;
    }
    match *mint.owner {
        TOKEN => d.len() == 82,
        TOKEN_2022 => d.len() == 82 || (d.len() > ACCOUNT_TYPE_AT && d[ACCOUNT_TYPE_AT] == 1 && extensions(&d, |kind, _| ALLOWED.contains(&kind))),
        _ => false,
    }
}
pub fn ata(owner: &Pubkey, mint: &Pubkey, token_program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[owner.as_ref(), token_program.as_ref(), mint.as_ref()], &ATA).0
}
/// What a token account holds. None when the account is not a token account of this mint.
pub fn balance(account: &AccountInfo, mint: &Pubkey) -> Option<u64> {
    let d = account.try_borrow_data().ok()?;
    if (*account.owner != TOKEN && *account.owner != TOKEN_2022) || d.len() < ACCOUNT_TYPE_AT || d[..32] != mint.to_bytes() || d[108] == 0 {
        return None;
    }
    Some(u64::from_le_bytes(d[64..72].try_into().ok()?))
}
/// True when a plain transfer into this account goes through: right mint, not frozen, no memo asked for.
pub fn receives(account: &AccountInfo, mint: &Pubkey) -> bool {
    if balance(account, mint).is_none() {
        return false;
    }
    let Ok(d) = account.try_borrow_data() else { return false };
    d[108] == 1 && (d.len() == ACCOUNT_TYPE_AT || extensions(&d, |kind, v| !(kind == MEMO_REQUIRED && v.first() == Some(&1))))
}

/// The mint and the programs of a token, once they are known to belong together.
#[derive(Clone)]
pub struct Coin<'info> {
    pub mint: AccountInfo<'info>,
    pub program: AccountInfo<'info>,
    pub ata_program: AccountInfo<'info>,
    pub system: AccountInfo<'info>,
}
impl<'info> Coin<'info> {
    /// None when an account is missing, or is not what its place asks for.
    pub fn new(mint: Option<AccountInfo<'info>>, program: Option<AccountInfo<'info>>, ata_program: Option<AccountInfo<'info>>, system: AccountInfo<'info>) -> Option<Self> {
        let c = Self { mint: mint?, program: program?, ata_program: ata_program?, system };
        ((*c.program.key == TOKEN || *c.program.key == TOKEN_2022) && c.mint.owner == c.program.key && *c.ata_program.key == ATA).then_some(c)
    }
    pub fn account_of(&self, owner: &Pubkey) -> Pubkey {
        ata(owner, self.mint.key, self.program.key)
    }
    /// Creates the associated token account of `owner` when there is none.
    pub fn open(&self, payer: &AccountInfo<'info>, account: &AccountInfo<'info>, owner: &AccountInfo<'info>) -> Result<()> {
        if !account.data_is_empty() {
            return Ok(());
        }
        let metas = vec![AccountMeta::new(*payer.key, true), AccountMeta::new(*account.key, false), AccountMeta::new_readonly(*owner.key, false), AccountMeta::new_readonly(*self.mint.key, false), AccountMeta::new_readonly(*self.system.key, false), AccountMeta::new_readonly(*self.program.key, false)];
        let infos = [payer.clone(), account.clone(), owner.clone(), self.mint.clone(), self.system.clone(), self.program.clone(), self.ata_program.clone()];
        call(&Instruction { program_id: ATA, accounts: metas, data: vec![1] }, &infos, &[])
    }
    /// `transfer_checked`, signed by `authority` itself or with its seeds.
    pub fn send(&self, from: &AccountInfo<'info>, to: &AccountInfo<'info>, authority: &AccountInfo<'info>, amount: u64, seeds: &[&[u8]]) -> Result<()> {
        if amount == 0 {
            return Ok(());
        }
        let decimals = self.mint.try_borrow_data()?[44];
        let mut data = vec![12];
        data.extend_from_slice(&amount.to_le_bytes());
        data.push(decimals);
        let metas = vec![AccountMeta::new(*from.key, false), AccountMeta::new_readonly(*self.mint.key, false), AccountMeta::new(*to.key, false), AccountMeta::new_readonly(*authority.key, true)];
        let infos = [from.clone(), self.mint.clone(), to.clone(), authority.clone(), self.program.clone()];
        call(&Instruction { program_id: *self.program.key, accounts: metas, data }, &infos, seeds)
    }
    /// Closes an empty token account. Its rent goes to `rent_to`.
    pub fn close(&self, account: &AccountInfo<'info>, rent_to: &AccountInfo<'info>, authority: &AccountInfo<'info>, seeds: &[&[u8]]) -> Result<()> {
        let metas = vec![AccountMeta::new(*account.key, false), AccountMeta::new(*rent_to.key, false), AccountMeta::new_readonly(*authority.key, true)];
        let infos = [account.clone(), rent_to.clone(), authority.clone(), self.program.clone()];
        call(&Instruction { program_id: *self.program.key, accounts: metas, data: vec![9] }, &infos, seeds)
    }
}
fn call<'info>(ix: &Instruction, infos: &[AccountInfo<'info>], seeds: &[&[u8]]) -> Result<()> {
    Ok(if seeds.is_empty() { invoke_signed(ix, infos, &[]) } else { invoke_signed(ix, infos, &[seeds]) }?)
}
