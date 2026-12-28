//! Answers whether one account is in the state a job asks for, at the moment it is asked. No accounts of its own, no admin. DESIGN.md section 5.
use anchor_lang::prelude::*;
use verdict_abi::{hash, VerdictRequestV1, VerdictV1, ABI, FAIL, NATIVE, PASS};

declare_id!("CWG9Asu1Y2MGXqhSn5EbwUBmeunVuhsvdrUosCG2HVr7");

#[error_code]
pub enum StateError {
    BadCheckData,
    TargetMismatch,
}

const DATA: u8 = 0;
const LAMPORTS: u8 = 1;
const CLOSED: u8 = 2;
const EQ: u8 = 0;
const NE: u8 = 1;
const GE: u8 = 2;
const LE: u8 = 3;
pub const CONDITION_FALSE: u16 = 30;

/// `check_data`, 104 bytes: version, target, owner, mode, offset, len, op, value.
pub struct Condition {
    pub target: Pubkey,
    pub owner: Pubkey,
    pub mode: u8,
    pub offset: usize,
    pub len: usize,
    pub op: u8,
    pub value: [u8; 32],
}
impl Condition {
    pub fn parse(d: &[u8]) -> Option<Self> {
        if d.len() != 104 || d[0] != 1 {
            return None;
        }
        let c = Self {
            target: Pubkey::new_from_array(d[1..33].try_into().ok()?),
            owner: Pubkey::new_from_array(d[33..65].try_into().ok()?),
            mode: d[65],
            offset: u32::from_le_bytes(d[66..70].try_into().ok()?) as usize,
            len: d[70] as usize,
            op: d[71],
            value: d[72..104].try_into().ok()?,
        };
        let ok = match c.mode {
            DATA => (1..=32).contains(&c.len) && (c.op == EQ || c.op == NE || ((c.op == GE || c.op == LE) && c.len <= 16)),
            LAMPORTS => c.offset == 0 && c.len == 8 && c.op <= LE,
            CLOSED => c.offset == 0 && c.len == 8 && c.op == EQ && c.owner == NATIVE && c.value == [0; 32],
            _ => false,
        };
        ok.then_some(c)
    }
    fn holds(&self, seen: &[u8]) -> bool {
        let want = &self.value[..self.len];
        match self.op {
            EQ => seen == want,
            NE => seen != want,
            // little endian, so the last byte weighs most
            GE => seen.iter().rev().cmp(want.iter().rev()).is_ge(),
            _ => seen.iter().rev().cmp(want.iter().rev()).is_le(),
        }
    }
    /// What the account shows, and whether that is what the job asks for.
    pub fn look(&self, account: &AccountInfo) -> Result<(bool, Vec<u8>)> {
        let owned = self.owner == NATIVE || *account.owner == self.owner;
        Ok(match self.mode {
            DATA => {
                let d = account.try_borrow_data()?;
                match d.get(self.offset..self.offset.saturating_add(self.len)) {
                    Some(seen) if owned => (self.holds(seen), seen.to_vec()),
                    _ => (false, vec![]),
                }
            }
            LAMPORTS => {
                let seen = account.lamports().to_le_bytes();
                (owned && self.holds(&seen), seen.to_vec())
            }
            _ => (account.lamports() == 0, account.lamports().to_le_bytes().to_vec()),
        })
    }
}

#[program]
pub mod verifier_state {
    use super::*;

    pub fn verdict_v1(ctx: Context<Verdict>, req: VerdictRequestV1) -> Result<VerdictV1> {
        require!(hash(&[&req.check_data]) == req.check_hash && req.artifact_len == 0, StateError::BadCheckData);
        let c = Condition::parse(&req.check_data).ok_or(StateError::BadCheckData)?;
        // anyone can send `judge` with any account, so a wrong one is an error and never a fail
        let target = ctx.remaining_accounts.first().filter(|a| *a.key == c.target).ok_or(StateError::TargetMismatch)?;
        let (holds, seen) = c.look(target)?;
        let mut first = [0; 8];
        let n = seen.len().min(8);
        first[..n].copy_from_slice(&seen[..n]);
        Ok(VerdictV1 { abi: ABI, status: if holds { PASS } else { FAIL }, reason: if holds { 0 } else { CONDITION_FALSE }, score: u64::from_le_bytes(first), units: 0, output_hash: hash(&[&seen]), payee: NATIVE })
    }
}

#[derive(Accounts)]
pub struct Verdict<'info> {
    /// CHECK: not read
    pub job: UncheckedAccount<'info>,
    /// CHECK: not read
    pub submission: UncheckedAccount<'info>,
}

#[cfg(test)]
mod tests {
    use super::*;
    fn data(mode: u8, offset: u32, len: u8, op: u8, value: &[u8]) -> Vec<u8> {
        let mut v = vec![1];
        v.extend([7; 32]);
        v.extend([0; 32]);
        v.push(mode);
        v.extend(offset.to_le_bytes());
        v.extend([len, op]);
        let mut x = [0; 32];
        x[..value.len()].copy_from_slice(value);
        v.extend(x);
        v
    }
    fn on(mode: u8, offset: u32, len: u8, op: u8, value: &[u8], owner: Option<Pubkey>, lamports: u64, bytes: &[u8]) -> Option<(bool, usize)> {
        let mut d = data(mode, offset, len, op, value);
        if let Some(o) = owner {
            d[33..65].copy_from_slice(o.as_ref());
        }
        let c = Condition::parse(&d)?;
        let (key, by) = (Pubkey::new_from_array([7; 32]), Pubkey::new_from_array([9; 32]));
        let (mut l, mut b) = (lamports, bytes.to_vec());
        let info = AccountInfo::new(&key, false, false, &mut l, &mut b, &by, false);
        let (ok, seen) = c.look(&info).unwrap();
        Some((ok, seen.len()))
    }
    #[test]
    fn numbers_in_data() {
        let b = [0, 0, 5, 1, 0, 0];
        for (op, value, want) in [(GE, 261u16, true), (GE, 262, false), (LE, 261, true), (LE, 260, false), (EQ, 261, true), (EQ, 260, false), (NE, 261, false), (NE, 260, true), (GE, 5, true), (LE, 256, false)] {
            assert_eq!(on(DATA, 2, 2, op, &value.to_le_bytes(), None, 1, &b), Some((want, 2)), "{op} {value}");
        }
        assert_eq!(on(DATA, 5, 2, EQ, &[0, 0], None, 1, &b), Some((false, 0)), "past the end");
        assert_eq!(on(DATA, u32::MAX, 32, NE, &[1], None, 1, &b), Some((false, 0)), "far past the end");
        assert_eq!(on(DATA, 0, 1, EQ, &[0], Some(Pubkey::new_from_array([9; 32])), 1, &b), Some((true, 1)));
        assert_eq!(on(DATA, 0, 1, EQ, &[0], Some(Pubkey::new_from_array([8; 32])), 1, &b), Some((false, 0)), "other owner");
    }
    #[test]
    fn lamports_and_closed() {
        assert_eq!(on(LAMPORTS, 0, 8, GE, &1000u64.to_le_bytes(), None, 1000, &[]), Some((true, 8)));
        assert_eq!(on(LAMPORTS, 0, 8, GE, &1000u64.to_le_bytes(), None, 999, &[]), Some((false, 8)));
        assert_eq!(on(LAMPORTS, 0, 8, LE, &1000u64.to_le_bytes(), Some(Pubkey::new_from_array([8; 32])), 1, &[]), Some((false, 8)), "other owner");
        assert_eq!(on(CLOSED, 0, 8, EQ, &[], None, 0, &[]), Some((true, 8)));
        assert_eq!(on(CLOSED, 0, 8, EQ, &[], None, 1, &[]), Some((false, 8)));
    }
    #[test]
    fn malformed() {
        for d in [data(3, 0, 8, 0, &[]), data(DATA, 0, 0, 0, &[]), data(DATA, 0, 33, 0, &[]), data(DATA, 0, 17, GE, &[]), data(DATA, 0, 1, 4, &[]), data(LAMPORTS, 1, 8, 0, &[]), data(LAMPORTS, 0, 4, 0, &[]), data(CLOSED, 0, 8, 1, &[]), data(CLOSED, 0, 8, 0, &[1])] {
            assert!(Condition::parse(&d).is_none());
        }
        assert!(Condition::parse(&data(DATA, 0, 32, NE, &[]))
            .is_some());
        let mut v2 = data(DATA, 0, 1, 0, &[]);
        v2[0] = 2;
        assert!(Condition::parse(&v2).is_none());
        assert!(Condition::parse(&v2[..103]).is_none());
    }
}
