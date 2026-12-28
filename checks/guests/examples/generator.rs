//! Makes the inputs: lines of small letters, so that the program that is compared sees text and not noise.
//! It gets the seed and the number of the case, 40 bytes.
#![no_std]

guests::guest!(lines);

fn lines(ask: &[u8], out: &mut [u8; guests::MOST]) -> usize {
    // FNV-1a over all 40 bytes starts the stream, so every case has its own.
    let mut x = ask.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x100_0000_01b3)) | 1;
    let mut next = || {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        x
    };
    let len = 1 + (next() % 200) as usize;
    for slot in &mut out[..len] {
        *slot = match next() >> 32 & 31 {
            n @ 0..=25 => b'a' + n as u8,
            31 => b'\n',
            _ => b' ',
        };
    }
    len
}
