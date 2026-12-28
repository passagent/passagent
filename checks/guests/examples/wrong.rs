//! Fast and wrong: the table is made with one digit of the polynomial changed.
#![no_std]

guests::guest!(checksum);

const TABLE: [u32; 256] = {
    let mut table = [0; 256];
    let mut i = 0;
    while i < 256 {
        let (mut crc, mut bit) = (i as u32, 0);
        while bit < 8 {
            crc = if crc & 1 == 1 { crc >> 1 ^ 0xEDB8_8321 } else { crc >> 1 };
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
};

fn checksum(input: &[u8], out: &mut [u8; guests::MOST]) -> usize {
    let crc = input.iter().fold(u32::MAX, |crc, b| crc >> 8 ^ TABLE[usize::from(crc as u8 ^ b)]);
    out[..4].copy_from_slice(&(!crc).to_le_bytes());
    4
}
