//! `code.match-reference`: on inputs made from the seed the work returns what the reference returns, for less fuel.
#![no_std]

use common::{
    BAD_PARAMS, Params, Passed, Say,
    host::{self, Failed, Guest},
    zeros,
};

common::check!(judge);

/// The longest input and the longest result.
const MOST: usize = 65_536;

fn sextet(b: u8) -> Option<u32> {
    Some(u32::from(match b {
        b'A'..=b'Z' => b - b'A',
        b'a'..=b'z' => b - b'a' + 26,
        b'0'..=b'9' => b - b'0' + 52,
        b'+' => 62,
        b'/' => 63,
        _ => return None,
    }))
}

/// Base64 with padding.
fn decode(text: &str) -> Option<&'static [u8]> {
    let text = text.as_bytes();
    if text.is_empty() || text.len() % 4 != 0 {
        return None;
    }
    let body = text.strip_suffix(b"==").or(text.strip_suffix(b"=")).unwrap_or(text);
    let out = zeros(body.len() * 3 / 4);
    let (mut held, mut bits, mut len) = (0, 0, 0);
    for b in body {
        held = held << 6 | sextet(*b)?;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out[len] = (held >> bits) as u8;
            len += 1;
            held &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// One stream of random numbers that runs on from case to case: xorshift64*.
struct Random(u64);

impl Random {
    fn new(seed: &[u8; 32]) -> Random {
        let first = u64::from_le_bytes([seed[0], seed[1], seed[2], seed[3], seed[4], seed[5], seed[6], seed[7]]);
        Random(if first == 0 { 0x9E37_79B9_7F4A_7C15 } else { first })
    }
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn fill(&mut self, out: &mut [u8]) {
        for part in out.chunks_mut(8) {
            part.copy_from_slice(&self.next().to_le_bytes()[..part.len()]);
        }
    }
}

fn judge(params: &Params, say: &mut Say) -> Passed {
    let number = |key, least, most| params.number(key).filter(|n| (least..=most).contains(n));
    let numbers = (
        number("cases", 1, 10_000),
        number("maxFuelPercent", 1, 99),
        number("inputMin", 0, MOST as u64),
        number("inputMax", 0, MOST as u64),
    );
    let (Some(cases), Some(percent), Some(min), Some(max)) = numbers else { return say.text(BAD_PARAMS).fail() };
    if min > max {
        return say.text(BAD_PARAMS).fail();
    }
    let module = |key| params.text(key).map(|text| decode(text).and_then(Guest::load));
    let generator = match module("generator") {
        Some(None) => return say.text("The generator is not a valid module").fail(),
        loaded => loaded.flatten(),
    };
    let Some(Some(reference)) = module("reference") else { return say.text("The reference is not a valid module").fail() };
    let Some(work) = Guest::work() else { return say.text("The work is not a valid module").fail() };

    let seed = host::seed();
    let mut random = Random::new(&seed);
    let (input, expected, result) = (zeros(MOST), zeros(MOST), zeros(MOST));
    let (mut by_reference, mut by_work) = (0u64, 0u64);
    for case in 0..cases {
        let shown = case as i64 + 1;
        let len = match generator {
            Some(generator) => {
                let mut ask = [0; 40];
                ask[..32].copy_from_slice(&seed);
                ask[32..].copy_from_slice(&case.to_le_bytes());
                match generator.call(&ask, input, u64::MAX) {
                    (Ok(len), _) => len,
                    _ => return say.text("The generator failed on case ").plain(shown).fail(),
                }
            }
            None => {
                let len = (min + random.next() % (max - min + 1)) as usize;
                random.fill(&mut input[..len]);
                len
            }
        };
        let input = &input[..len];
        let (Ok(wanted), used) = reference.call(input, expected, u64::MAX) else {
            return say.text("The reference failed on case ").plain(shown).fail();
        };
        by_reference += used;
        let (given, used) = work.call(input, result, 4 * used + 10_000);
        by_work += used;
        host::set_score(by_work);
        let sentence = match given {
            Ok(len) if result[..len] == expected[..wanted] => continue,
            Ok(_) => " differs",
            Err(Failed::Trapped) => " trapped",
            Err(Failed::OutOfFuel) => " ran out of fuel",
            Err(Failed::TooMuch) => " returned too much",
        };
        return say.text("Case ").plain(shown).text(sentence).fail();
    }
    let share = (by_work * 100).div_ceil(by_reference) as i64;
    if by_work * 100 > by_reference * percent {
        return say.text("Used ").plain(share).text("% of the reference's fuel, limit ").plain(percent as i64).text("%").fail();
    }
    if cases == 1 {
        say.text("The one case matches at ");
    } else {
        say.text("All ").count(cases as usize).text(" cases match at ");
    }
    say.plain(share).text("% of the fuel").pass()
}
