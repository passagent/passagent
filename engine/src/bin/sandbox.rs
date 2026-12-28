//! Runs checks natively. Reads one run per line from standard input, seven words separated by tabs:
//! `name check params artifact seed fuel slice`. The three inputs are file paths, or `-` for no bytes; the seed is hex;
//! `slice` 0 means in one go. Writes one line per run: `name status reason score units digest output`, the last as hex.

use sandbox_engine::Run;
use std::io::{self, BufRead, Write};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok()).collect()
}

fn read(path: &str) -> io::Result<Vec<u8>> {
    if path == "-" { Ok(Vec::new()) } else { std::fs::read(path) }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let line = line?;
        let [name, check, params, artifact, seed, fuel, slice] = line.split('\t').collect::<Vec<_>>()[..] else {
            return Err(format!("expected seven words: {line}").into());
        };
        let seed = unhex(seed).and_then(|s| s.try_into().ok()).ok_or("the seed is not 32 bytes of hex")?;
        let mut run = Run::new(&read(check)?, &read(params)?, &read(artifact)?, seed, fuel.parse()?);
        let slice: u64 = slice.parse()?;
        while !run.step(if slice == 0 { u64::MAX } else { slice }) {}
        let v = run.verdict().ok_or("the run gave no verdict")?;
        writeln!(out, "{name}\t{}\t{}\t{}\t{}\t{}\t{}", v.status, v.reason, v.score, v.units, hex(&v.digest), hex(&v.output))?;
    }
    Ok(())
}
