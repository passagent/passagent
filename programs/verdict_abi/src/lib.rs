//! What the escrow and its verifiers have in common. DESIGN.md sections 4.2, 4.3 and 4.7.
use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;

pub mod coin;

pub const ABI: u8 = 1;
/// 32 zero bytes: SOL where a mint is expected, "none" where an address is.
pub const NATIVE: Pubkey = Pubkey::new_from_array([0; 32]);
pub const PENDING: u8 = 0;
pub const PASS: u8 = 1;
pub const FAIL: u8 = 2;

/// First eight bytes of sha256("global:verdict_v1").
pub const VERDICT_V1: [u8; 8] = [137, 188, 114, 13, 203, 182, 206, 236];

/// What the escrow asks. The verifier gets the job and the submission as accounts 0 and 1, then whatever the caller of `judge` added.
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct VerdictRequestV1 {
    pub job: Pubkey,
    pub submission: Pubkey,
    pub worker: Pubkey,
    pub check_hash: [u8; 32],
    pub params_hash: [u8; 32],
    pub artifact_hash: [u8; 32],
    pub artifact_len: u32,
    pub seed: [u8; 32],
    pub revealed_at: i64,
    pub verdict_timeout_secs: u32,
    pub check_data: Vec<u8>,
    pub witness: Vec<u8>,
}

/// What the verifier answers, as return data: exactly 84 bytes.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct VerdictV1 {
    pub abi: u8,
    pub status: u8,
    pub reason: u16,
    pub score: u64,
    pub units: u64,
    pub output_hash: [u8; 32],
    /// Receives the job's verify pay. Zero: nobody.
    pub payee: Pubkey,
}
impl VerdictV1 {
    pub const LEN: usize = 84;
    pub fn pending() -> Self {
        Self { abi: ABI, status: PENDING, reason: 0, score: 0, units: 0, output_hash: [0; 32], payee: NATIVE }
    }
}

pub fn hash(parts: &[&[u8]]) -> [u8; 32] {
    hashv(parts).to_bytes()
}
pub fn commitment(job: &Pubkey, worker: &Pubkey, artifact_hash: &[u8; 32], artifact_len: u32, salt: &[u8; 32]) -> [u8; 32] {
    hash(&[b"commit.v1", job.as_ref(), worker.as_ref(), artifact_hash, &artifact_len.to_le_bytes(), salt])
}
pub fn seed(slot_hash: &[u8; 32], submission: &Pubkey) -> [u8; 32] {
    hash(&[b"seed.v1", slot_hash, submission.as_ref()])
}
pub fn input_hash(params_hash: &[u8; 32], artifact_hash: &[u8; 32], seed: &[u8; 32]) -> [u8; 32] {
    hash(&[b"input.v1", params_hash, artifact_hash, seed])
}
#[allow(clippy::too_many_arguments)]
pub fn digest(check_hash: &[u8; 32], input: &[u8; 32], status: u8, reason: u16, score: u64, units: u64, output_hash: &[u8; 32]) -> [u8; 32] {
    hash(&[b"verdict.v1", check_hash, input, &[status], &reason.to_le_bytes(), &score.to_le_bytes(), &units.to_le_bytes(), output_hash])
}

/// Takes lamports out of an account this program owns.
pub fn move_lamports(from: &AccountInfo, to: &AccountInfo, amount: u64) -> Result<()> {
    if amount == 0 || from.key == to.key {
        return Ok(());
    }
    let left = from.lamports().checked_sub(amount).ok_or(ProgramError::InsufficientFunds)?;
    **from.try_borrow_mut_lamports()? = left;
    let more = to.lamports().checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
    **to.try_borrow_mut_lamports()? = more;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn h(s: &str) -> [u8; 32] {
        let mut o = [0; 32];
        for (i, b) in o.iter_mut().enumerate() {
            *b = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap();
        }
        o
    }
    /// INTERFACE.md section 8.
    #[test]
    fn digest_vector() {
        let check = hash(&[b"sample check module bytes"]);
        let input = input_hash(&hash(&[b"{\"rounds\":1000}"]), &hash(&[b"hello"]), &hash(&[b"sample seed"]));
        assert_eq!(input, h("cb2952e42ad2d5491d33a4b61ab7bf59dfebcdf2a3e1312be700424fed9ca86e"));
        assert_eq!(digest(&check, &input, 1, 0, 100, 5_134_581, &hash(&[b"ok"])), h("53b1ba4cd7d5230d000d3fe1aae13cf05f90b42fa9646c8a2e70d70245bd1811"));
        assert_eq!(digest(&check, &input, 2, 2, 0, 1_000_000, &hash(&[b""])), h("f01a8a79c1d2620f1020f71e9edc3982e64402b1e4fb615eb0fae2dffd2d974e"));
    }
    #[test]
    fn names() {
        assert_eq!(VERDICT_V1, hash(&[b"global:verdict_v1"])[..8]);
        let mut v = Vec::new();
        VerdictV1::pending().serialize(&mut v).unwrap();
        assert_eq!(v.len(), VerdictV1::LEN);
    }
}
