//! The reference: the CRC-32 of the input, one bit at a time. Four bytes, lowest first.
#![no_std]

guests::guest!(checksum);

fn checksum(input: &[u8], out: &mut [u8; guests::MOST]) -> usize {
    let mut crc = u32::MAX;
    for byte in input {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { crc >> 1 ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    out[..4].copy_from_slice(&(!crc).to_le_bytes());
    4
}
