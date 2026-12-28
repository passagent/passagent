//! `formula.fit`: one line of whole number arithmetic in `n` that gives the output of every row.
#![no_std]

use common::{BAD_PARAMS, NOT_TEXT, Params, Passed, Say, host, room, work, zeros};

common::check!(judge);

const NOT_A_FORMULA: &str = "This is not a formula";
const DEEP: usize = 32;

#[derive(Clone, Copy)]
enum Step {
    N,
    Number(i64),
    Minus,
    Two(u8),
}

enum Broken {
    Zero,
    Overflow,
}

/// Reads the formula into steps for a stack: operands first, then the operation.
struct Reader<'a> {
    text: &'a [u8],
    at: usize,
    depth: usize,
    steps: &'a mut [Step],
    len: usize,
}

impl Reader<'_> {
    /// The next character that is not a space, 0 at the end.
    fn peek(&mut self) -> u8 {
        while matches!(self.text.get(self.at), Some(b' ' | b'\t')) {
            self.at += 1;
        }
        self.text.get(self.at).copied().unwrap_or(0)
    }
    fn push(&mut self, step: Step) {
        self.steps[self.len] = step;
        self.len += 1;
    }
    fn expr(&mut self) -> Option<()> {
        self.term()?;
        while let op @ (b'+' | b'-') = self.peek() {
            self.at += 1;
            self.term()?;
            self.push(Step::Two(op));
        }
        Some(())
    }
    fn term(&mut self) -> Option<()> {
        self.factor()?;
        while let op @ (b'*' | b'/' | b'%') = self.peek() {
            self.at += 1;
            self.factor()?;
            self.push(Step::Two(op));
        }
        Some(())
    }
    fn factor(&mut self) -> Option<()> {
        let first = self.peek();
        match first {
            b'n' => {
                self.at += 1;
                self.push(Step::N);
            }
            b'0'..=b'9' => {
                let from = self.at;
                let mut n = 0i64;
                while let Some(b @ b'0'..=b'9') = self.text.get(self.at) {
                    if self.at - from == 18 {
                        return None;
                    }
                    n = n * 10 + i64::from(b - b'0');
                    self.at += 1;
                }
                self.push(Step::Number(n));
            }
            b'-' | b'(' => {
                self.at += 1;
                self.depth += 1;
                if self.depth > DEEP {
                    return None;
                }
                if first == b'-' {
                    self.factor()?;
                    self.push(Step::Minus);
                } else {
                    self.expr()?;
                    if self.peek() != b')' {
                        return None;
                    }
                    self.at += 1;
                }
                self.depth -= 1;
            }
            _ => return None,
        }
        Some(())
    }
}

fn value(steps: &[Step], stack: &mut [i64], n: i64) -> Result<i64, Broken> {
    let mut top = 0;
    for step in steps {
        match *step {
            Step::N | Step::Number(_) => {
                stack[top] = if let Step::Number(x) = *step { x } else { n };
                top += 1;
            }
            Step::Minus => stack[top - 1] = stack[top - 1].checked_neg().ok_or(Broken::Overflow)?,
            Step::Two(op) => {
                top -= 1;
                let (a, b) = (stack[top - 1], stack[top]);
                let result = match op {
                    b'+' => a.checked_add(b),
                    b'-' => a.checked_sub(b),
                    b'*' => a.checked_mul(b),
                    _ if b == 0 => return Err(Broken::Zero),
                    b'/' => a.checked_div(b),
                    _ => a.checked_rem(b),
                };
                stack[top - 1] = result.ok_or(Broken::Overflow)?;
            }
        }
    }
    Ok(stack[0])
}

/// A whole number of up to 19 digits inside the 64 bit range.
fn integer(text: &str) -> Option<i64> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    if digits.is_empty() || digits.len() > 19 {
        return None;
    }
    let size = i128::from(common::number(digits)?);
    i64::try_from(if digits.len() < text.len() { -size } else { size }).ok()
}

/// The rows, or the sentence that says why they are no use.
fn pairs(list: &str) -> Result<&'static [(i64, i64)], &'static str> {
    const INVALID: &str = "The rows are not valid";
    let pairs = room(64, (0, 0));
    let mut len = 0;
    for pair in list.split_whitespace() {
        let (input, output) = pair.split_once('=').ok_or(INVALID)?;
        let row = (integer(input).ok_or(INVALID)?, integer(output).ok_or(INVALID)?);
        if len == 64 || pairs[..len].iter().any(|r| r.0 == row.0) {
            return Err(INVALID);
        }
        pairs[len] = row;
        len += 1;
    }
    let pairs = &pairs[..len];
    if len < 4 || pairs.iter().all(|r| r.1 == pairs[0].1) {
        return Err("The rows are too few to mean anything");
    }
    Ok(pairs)
}

fn judge(params: &Params, say: &mut Say) -> Passed {
    let Some(limit) = params.number("maxLen") else { return say.text(BAD_PARAMS).fail() };
    let rows = match pairs(params.text("rows").unwrap_or("")) {
        Ok(rows) => rows,
        Err(sentence) => return say.text(sentence).fail(),
    };
    let Some(work) = work() else { return say.text(NOT_TEXT).fail() };
    let text = work.trim();
    if text.contains(['\n', '\r']) {
        return say.text("Expected one line").fail();
    }
    let known = |c: char| matches!(c, 'n' | '0'..='9' | '+' | '-' | '*' | '/' | '%' | '(' | ')' | ' ' | '\t');
    if let Some(at) = text.chars().position(|c| !known(c)) {
        return say.text("Character ").plain(at as i64 + 1).text(" is not allowed").fail();
    }
    let steps = room(text.len(), Step::N);
    let mut r = Reader { text: text.as_bytes(), at: 0, depth: 0, steps, len: 0 };
    if r.expr().is_none() || r.peek() != 0 {
        return say.text(NOT_A_FORMULA).fail();
    }
    let len = text.bytes().filter(|b| !matches!(b, b' ' | b'\t')).count();
    host::set_score(len as u64);
    if len as u64 > limit {
        say.text("The formula has ").plain(len as i64).text(if len == 1 { " character, limit " } else { " characters, limit " });
        return say.plain(limit as i64).fail();
    }
    let (steps, stack) = (&r.steps[..r.len], zeros(r.len));
    for (input, output) in rows {
        let result = value(steps, stack, *input);
        if matches!(result, Ok(x) if x == *output) {
            continue;
        }
        say.text("n = ").plain(*input);
        return match result {
            Ok(x) => say.text(" gives ").plain(x).text(", expected ").plain(*output).fail(),
            Err(Broken::Zero) => say.text(" divides by zero").fail(),
            Err(Broken::Overflow) => say.text(" overflows").fail(),
        };
    }
    say.text("All ").plain(rows.len() as i64).text(" rows fit").pass()
}
