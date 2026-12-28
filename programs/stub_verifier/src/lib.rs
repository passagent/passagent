//! Only for tests. The first byte of `check_data` says what this verifier does; the witness overrides it when it is not empty. Never deployed.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::Instruction,
    program::{invoke, set_return_data},
};
use verdict_abi::{hash, VerdictRequestV1, VerdictV1, ABI};

declare_id!("StubVerif1er1111111111111111111111111111111");

#[program]
pub mod stub_verifier {
    use super::*;

    pub fn verdict_v1<'info>(ctx: Context<'info, Verdict<'info>>, req: VerdictRequestV1) -> Result<()> {
        let rest = ctx.remaining_accounts;
        let d = if req.witness.is_empty() { &req.check_data } else { &req.witness };
        let payee = d.get(1..33).map(|b| Pubkey::new_from_array(b.try_into().unwrap())).unwrap_or_default();
        let mut v = VerdictV1 { abi: ABI, status: 1, reason: 0, score: 7, units: 9, output_hash: hash(&[b"stub"]), payee };
        match d.first().copied().unwrap_or(0) {
            // pass, fail, pending
            0 => {}
            1 => (v.status, v.reason) = (2, 1),
            2 => v = VerdictV1::pending(),
            // answers that are not answers
            3 => v.status = 3,
            4 => v.abi = 2,
            5 => {
                set_return_data(&[1; 83]);
                return Ok(());
            }
            6 => return Ok(()),
            7 => return err!(ErrorCode::RequireViolated),
            // never ends
            8 => loop {
                core::hint::black_box(hash(&[&[1; 64]]));
            },
            // calls the escrow back: skip() with the accounts it was given
            9 => {
                let core = rest.first().unwrap();
                let metas = vec![AccountMeta::new_readonly(*rest[1].key, false), AccountMeta::new_readonly(ctx.accounts.job.key(), false), AccountMeta::new_readonly(ctx.accounts.submission.key(), false)];
                invoke(&Instruction { program_id: *core.key, accounts: metas, data: hash(&[b"global:skip"])[..8].to_vec() }, &[rest[1].clone(), ctx.accounts.job.to_account_info(), ctx.accounts.submission.to_account_info(), core.clone()])?;
            }
            // lets another program answer: the token program says how large an account of a mint is
            10 => {
                let (token, mint) = (rest.first().unwrap(), &rest[1]);
                invoke(&Instruction { program_id: *token.key, accounts: vec![AccountMeta::new_readonly(*mint.key, false)], data: vec![21] }, &[mint.clone(), token.clone()])?;
                return Ok(());
            }
            _ => return err!(ErrorCode::RequireViolated),
        }
        let mut out = Vec::new();
        v.serialize(&mut out)?;
        set_return_data(&out);
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Verdict<'info> {
    /// CHECK: handed on
    pub job: UncheckedAccount<'info>,
    /// CHECK: handed on
    pub submission: UncheckedAccount<'info>,
}
