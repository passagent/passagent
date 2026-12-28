//! The hashed messages of a verdict. All SHA-256, integers little endian.

use sha2::{Digest, Sha256};

pub type Hash = [u8; 32];

pub fn sha256(parts: &[&[u8]]) -> Hash {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

pub fn input_hash(params: &Hash, artifact: &Hash, seed: &Hash) -> Hash {
    sha256(&[b"input.v1", params, artifact, seed])
}

pub fn digest(check: &Hash, input: &Hash, status: u8, reason: u16, score: u64, units: u64, output: &Hash) -> Hash {
    sha256(&[
        b"verdict.v1",
        check,
        input,
        &[status],
        &reason.to_le_bytes(),
        &score.to_le_bytes(),
        &units.to_le_bytes(),
        output,
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(h: &Hash) -> String {
        h.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn vector() {
        let check = sha256(&[b"sample check module bytes"]);
        let input = input_hash(&sha256(&[b"{\"rounds\":1000}"]), &sha256(&[b"hello"]), &sha256(&[b"sample seed"]));
        assert_eq!(hex(&input), "cb2952e42ad2d5491d33a4b61ab7bf59dfebcdf2a3e1312be700424fed9ca86e");
        let pass = digest(&check, &input, 1, 0, 100, 5_134_581, &sha256(&[b"ok"]));
        assert_eq!(hex(&pass), "53b1ba4cd7d5230d000d3fe1aae13cf05f90b42fa9646c8a2e70d70245bd1811");
        let fail = digest(&check, &input, 2, 2, 0, 1_000_000, &sha256(&[]));
        assert_eq!(hex(&fail), "f01a8a79c1d2620f1020f71e9edc3982e64402b1e4fb615eb0fae2dffd2d974e");
    }
}
