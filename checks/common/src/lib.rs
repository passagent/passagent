//! What the check templates share: the host functions of `check.v1`, memory, the parameters, rows of text, and the
//! sentence a check ends with. No floating point, no allocator, no formatting machinery, so that the modules stay small.
#![no_std]

pub mod host;
pub mod json;
mod memory;
mod say;

pub use memory::{room, zeros};
pub use say::Say;

/// How a judgement ends: the sentence is written, this is the verdict.
pub type Passed = bool;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// The export of a check: reads parameters and work, lets `judge` decide, hands the sentence over.
#[macro_export]
macro_rules! check {
    ($judge:path) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn check() -> i32 {
            let mut say = $crate::Say::new();
            let passed = match $crate::Params::read() {
                Some(params) => $judge(&params, &mut say),
                None => say.text($crate::BAD_PARAMS).fail(),
            };
            $crate::host::output(say.bytes());
            i32::from(passed)
        }
    };
}

pub const BAD_PARAMS: &str = "The parameters are not valid";
pub const NOT_TEXT: &str = "The work is not UTF-8 text";

/// The parameters: one JSON object. When a key is there twice the last one counts.
pub struct Params {
    entries: &'static [(&'static str, &'static str)],
}

impl Params {
    pub fn read() -> Option<Params> {
        struct Top {
            entries: &'static mut [(&'static str, &'static str)],
            len: usize,
        }
        impl json::Members for Top {
            fn member(&mut self, object: u32, key: &'static str, value: json::Value) -> bool {
                if object == 0 {
                    let value = match value {
                        json::Value::Text(t) => t,
                        json::Value::Number(raw) => raw,
                        _ => return true,
                    };
                    self.entries[self.len] = (key, value);
                    self.len += 1;
                }
                true
            }
        }
        let text = core::str::from_utf8(host::params()).ok()?;
        // Three quotes and a colon are the least a member takes.
        let mut top = Top { entries: room(text.len() / 4 + 1, ("", "")), len: 0 };
        match json::parse(text, &mut top) {
            Ok(json::Value::Object) => Some(Params { entries: &top.entries[..top.len] }),
            _ => None,
        }
    }

    /// A value as text. An absent key and an empty text are the same.
    pub fn text(&self, key: &str) -> Option<&'static str> {
        self.entries.iter().rev().find(|e| e.0 == key).map(|e| e.1).filter(|v| !v.is_empty())
    }

    /// A whole number that is not negative.
    pub fn number(&self, key: &str) -> Option<u64> {
        number(trim(self.text(key)?))
    }
}

/// Digits as a number, None when there is anything else or it is above the 64 bit range.
pub fn number(text: &str) -> Option<u64> {
    if text.is_empty() {
        return None;
    }
    text.bytes().try_fold(0u64, |n, b| match b {
        b'0'..=b'9' => n.checked_mul(10)?.checked_add(u64::from(b - b'0')),
        _ => None,
    })
}

/// The work as text.
pub fn work() -> Option<&'static str> {
    core::str::from_utf8(host::work()).ok()
}

/// Without white space at both ends. The same as `str::trim`, and cheap for ASCII.
pub fn trim(text: &str) -> &str {
    let space = |b: u8| matches!(b, b'\t'..=b'\r' | b' ');
    let mut bytes = text.as_bytes();
    let mut from = 0;
    while let [b, rest @ ..] = bytes
        && space(*b)
    {
        bytes = rest;
        from += 1;
    }
    while let [rest @ .., b] = bytes
        && space(*b)
    {
        bytes = rest;
    }
    // Only ASCII was cut off, so both ends are between two characters.
    let inner = unsafe { text.get_unchecked(from..from + bytes.len()) };
    match bytes {
        [first, .., last] if *first < 0x80 && *last < 0x80 => inner,
        [only] if *only < 0x80 => inner,
        _ => inner.trim(),
    }
}

/// The parts between ASCII separators, trimmed, empty ones dropped.
pub fn parts(text: &str, separator: impl Fn(u8) -> bool) -> impl Iterator<Item = &str> {
    let mut rest = Some(text);
    core::iter::from_fn(move || {
        loop {
            let text = rest?;
            let end = text.bytes().position(&separator);
            // A separator is ASCII, so both sides of it are whole characters.
            let part = unsafe { text.get_unchecked(..end.unwrap_or(text.len())) };
            rest = end.map(|e| unsafe { text.get_unchecked(e + 1..) });
            let part = trim(part);
            if !part.is_empty() {
                return Some(part);
            }
        }
    })
}

/// Rows of text: split on line feeds, trimmed, empty ones dropped.
pub fn rows(text: &str) -> impl Iterator<Item = &str> {
    parts(text, |b| b == b'\n')
}
