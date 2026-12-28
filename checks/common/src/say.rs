//! The sentence a check ends with.

/// Text that comes from the poster or the worker is cut after this many characters.
const CUT: usize = 64;
const ROOM: usize = 2_048;

pub struct Say {
    buf: [u8; ROOM],
    len: usize,
}

impl Say {
    #[allow(clippy::new_without_default)]
    pub fn new() -> Say {
        Say { buf: [0; ROOM], len: 0 }
    }
    pub fn bytes(&self) -> &[u8] {
        &self.buf[..self.len]
    }
    /// A sentence that would not fit ends early, between two characters.
    pub fn text(&mut self, text: &str) -> &mut Say {
        for c in text.chars() {
            let mut utf8 = [0; 4];
            let bytes = c.encode_utf8(&mut utf8).as_bytes();
            if self.len + bytes.len() > ROOM {
                break;
            }
            for b in bytes {
                self.buf[self.len] = *b;
                self.len += 1;
            }
        }
        self
    }
    /// A name somebody else chose.
    pub fn name(&mut self, name: &str) -> &mut Say {
        match name.char_indices().nth(CUT) {
            None => self.text(name),
            Some((end, _)) => self.text(&name[..end]).text("…"),
        }
    }
    fn digits(&mut self, mut n: u128, commas: bool) -> &mut Say {
        // 39 digits and 12 commas are the most there can be.
        let (mut buf, mut at, mut count) = ([0u8; 52], 52, 0);
        loop {
            if commas && count > 0 && count % 3 == 0 {
                at -= 1;
                buf[at] = b',';
            }
            at -= 1;
            buf[at] = b'0' + (n % 10) as u8;
            n /= 10;
            count += 1;
            if n == 0 {
                break;
            }
        }
        // Digits and commas are ASCII.
        self.text(unsafe { core::str::from_utf8_unchecked(&buf[at..]) })
    }
    /// How many: a comma every three digits.
    pub fn count(&mut self, n: usize) -> &mut Say {
        self.digits(n as u128, true)
    }
    /// A sum: a comma every three digits.
    pub fn sum(&mut self, n: i128) -> &mut Say {
        if n < 0 {
            self.text("-");
        }
        self.digits(n.unsigned_abs(), true)
    }
    /// Plain digits: which row, which case, a value of a formula.
    pub fn plain(&mut self, n: i64) -> &mut Say {
        if n < 0 {
            self.text("-");
        }
        self.digits(u128::from(n.unsigned_abs()), false)
    }
    /// `1 line`, `3 lines`.
    pub fn counted(&mut self, n: usize, one: &str, many: &str) -> &mut Say {
        self.count(n).text(if n == 1 { one } else { many })
    }
    pub fn pass(&mut self) -> bool {
        true
    }
    pub fn fail(&mut self) -> bool {
        false
    }
}
