//! `table.sums`: every number of a list, or every value in one column of a table, is a whole number and they add up.
#![no_std]

use common::{BAD_PARAMS, NOT_TEXT, Params, Passed, Say, host, parts, rows, trim, work};

common::check!(judge);

/// A whole number of at most 30 digits. So many rows fit into the work that the sum stays far inside 128 bits.
fn whole(text: &str) -> Option<i128> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    if digits.is_empty() || digits.len() > 30 {
        return None;
    }
    let mut n = 0i128;
    for b in digits.bytes() {
        if !b.is_ascii_digit() {
            return None;
        }
        n = n * 10 + i128::from(b - b'0');
    }
    Some(if digits.len() < text.len() { -n } else { n })
}

/// A cell of a table row, trimmed. In double quotes it may hold commas, and `""` stands for one quote.
struct Cell {
    text: &'static str,
    /// A quote inside is still written twice.
    doubled: bool,
}

impl Cell {
    fn is(&self, name: &str) -> bool {
        if !self.doubled {
            return trim(self.text) == name;
        }
        // Compare as if the quotes were single: skip one of each two.
        let mut bytes = trim(self.text).bytes();
        let mut same = name.bytes();
        while let Some(b) = bytes.next() {
            if b == b'"' {
                bytes.next();
            }
            if same.next() != Some(b) {
                return false;
            }
        }
        same.next().is_none()
    }
}

/// The cells of a row. A quote that is not closed, or text after a closing quote, ends the row.
fn cells(row: &'static str) -> impl Iterator<Item = Cell> {
    let mut rest = Some(row);
    core::iter::from_fn(move || {
        let text = rest?;
        let text = if text.starts_with(',') { text } else { text.trim_start() };
        let Some(quoted) = text.strip_prefix('"') else {
            let end = text.bytes().position(|b| b == b',');
            rest = end.map(|e| &text[e + 1..]);
            return Some(Cell { text: &text[..end.unwrap_or(text.len())], doubled: false });
        };
        rest = None;
        let (bytes, mut end, mut doubled) = (quoted.as_bytes(), 0, false);
        loop {
            match (bytes.get(end)?, bytes.get(end + 1)) {
                (b'"', Some(b'"')) => {
                    doubled = true;
                    end += 2;
                }
                (b'"', _) => break,
                _ => end += 1,
            }
        }
        let after = quoted[end + 1..].trim_start();
        rest = match after.strip_prefix(',') {
            None if !after.is_empty() => return None,
            next => next,
        };
        Some(Cell { text: &quoted[..end], doubled })
    })
}

fn judge(params: &Params, say: &mut Say) -> Passed {
    let Some(total) = params.text("total").and_then(|t| total(trim(t))) else { return say.text(BAD_PARAMS).fail() };
    let Some(work) = work() else { return say.text(NOT_TEXT).fail() };
    let column = params.text("column").map(trim).filter(|c| !c.is_empty());
    let (mut sum, mut count) = (0i128, 0usize);
    let mut add = |value: Option<i128>| {
        count += 1;
        match value {
            Some(n) => sum += n,
            None => return false,
        }
        true
    };
    let good = match column {
        None => parts(work, |b| matches!(b, b'\n' | b'+')).all(|x| add(whole(x))),
        Some(name) => {
            let mut rows = rows(work);
            let Some(header) = rows.next() else { return say.text("There are no rows").fail() };
            let Some(at) = cells(header).position(|c| c.is(name)) else {
                return say.text("There is no column named ").name(name).fail();
            };
            rows.all(|row| add(cells(row).nth(at).and_then(|c| whole(trim(c.text)))))
        }
    };
    if count == 0 {
        return say.text("There are no rows").fail();
    }
    if !good {
        return say.text("Row ").plain(count as i64).text(" is not a whole number").fail();
    }
    host::set_score(sum as u64);
    say.text("Rows add up to ").sum(sum);
    Some(sum) == total
}

/// The total to reach. Some(None) is a whole number that no sum can reach, because it has too many digits.
fn total(text: &str) -> Option<Option<i128>> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let short = digits.trim_start_matches('0');
    if short.len() > 38 {
        return Some(None);
    }
    let n = short.bytes().fold(0i128, |n, b| n * 10 + i128::from(b - b'0'));
    Some(Some(if digits.len() < text.len() { -n } else { n }))
}
