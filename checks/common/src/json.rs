//! A strict JSON reader. It goes over the text once, checks all of it, and reports every member of every object.
//! Numbers stay text: nothing is turned into floating point.

use crate::memory;

#[derive(Clone, Copy)]
pub enum Value {
    Text(&'static str),
    /// The number as it is written.
    Number(&'static str),
    Boolean,
    Null,
    Object,
    Array,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Bad {
    Syntax,
    /// Objects and arrays in each other, more than 32 deep.
    Deep,
    /// The receiver of the members said stop.
    Stopped,
}

pub trait Members {
    /// Objects are numbered in the order they begin; the outermost is 0. False stops the reading.
    fn member(&mut self, object: u32, key: &'static str, value: Value) -> bool;
}

const DEPTH: u32 = 32;

struct Reader<'m, M> {
    text: &'static str,
    at: usize,
    objects: u32,
    members: &'m mut M,
}

pub fn parse(text: &'static str, members: &mut impl Members) -> Result<Value, Bad> {
    let mut r = Reader { text, at: 0, objects: 0, members };
    let value = r.value(0)?;
    r.space();
    if r.at == text.len() { Ok(value) } else { Err(Bad::Syntax) }
}

impl<M: Members> Reader<'_, M> {
    fn peek(&self) -> u8 {
        self.text.as_bytes().get(self.at).copied().unwrap_or(0)
    }
    fn space(&mut self) {
        while matches!(self.peek(), b' ' | b'\n' | b'\r' | b'\t') {
            self.at += 1;
        }
    }
    fn eat(&mut self, b: u8) -> bool {
        let there = self.peek() == b;
        self.at += usize::from(there);
        there
    }
    fn need(&mut self, b: u8) -> Result<(), Bad> {
        if self.eat(b) { Ok(()) } else { Err(Bad::Syntax) }
    }
    fn word(&mut self, word: &str, value: Value) -> Result<Value, Bad> {
        if !self.text.as_bytes()[self.at..].starts_with(word.as_bytes()) {
            return Err(Bad::Syntax);
        }
        self.at += word.len();
        Ok(value)
    }

    fn value(&mut self, depth: u32) -> Result<Value, Bad> {
        self.space();
        match self.peek() {
            b'"' => Ok(Value::Text(self.string()?)),
            b'-' | b'0'..=b'9' => self.number(),
            b't' => self.word("true", Value::Boolean),
            b'f' => self.word("false", Value::Boolean),
            b'n' => self.word("null", Value::Null),
            b'{' | b'[' if depth == DEPTH => Err(Bad::Deep),
            b'{' => self.object(depth + 1),
            b'[' => self.array(depth + 1),
            _ => Err(Bad::Syntax),
        }
    }

    fn object(&mut self, depth: u32) -> Result<Value, Bad> {
        let object = self.objects;
        self.objects += 1;
        self.at += 1;
        self.space();
        if self.eat(b'}') {
            return Ok(Value::Object);
        }
        loop {
            self.space();
            let key = self.string()?;
            self.space();
            self.need(b':')?;
            let value = self.value(depth)?;
            if !self.members.member(object, key, value) {
                return Err(Bad::Stopped);
            }
            self.space();
            if self.eat(b'}') {
                return Ok(Value::Object);
            }
            self.need(b',')?;
        }
    }

    fn array(&mut self, depth: u32) -> Result<Value, Bad> {
        self.at += 1;
        self.space();
        if self.eat(b']') {
            return Ok(Value::Array);
        }
        loop {
            self.value(depth)?;
            self.space();
            if self.eat(b']') {
                return Ok(Value::Array);
            }
            self.need(b',')?;
        }
    }

    fn digits(&mut self) -> Result<(), Bad> {
        let from = self.at;
        while self.peek().is_ascii_digit() {
            self.at += 1;
        }
        if self.at > from { Ok(()) } else { Err(Bad::Syntax) }
    }

    fn number(&mut self) -> Result<Value, Bad> {
        let from = self.at;
        self.eat(b'-');
        if !self.eat(b'0') {
            self.digits()?;
        }
        if self.eat(b'.') {
            self.digits()?;
        }
        if self.eat(b'e') || self.eat(b'E') {
            if !self.eat(b'+') {
                self.eat(b'-');
            }
            self.digits()?;
        }
        Ok(Value::Number(&self.text[from..self.at]))
    }

    fn string(&mut self) -> Result<&'static str, Bad> {
        self.need(b'"')?;
        let from = self.at;
        loop {
            match self.peek() {
                b'"' => {
                    self.at += 1;
                    return Ok(&self.text[from..self.at - 1]);
                }
                b'\\' => return self.escaped(from),
                0..0x20 => return Err(Bad::Syntax),
                _ => self.at += 1,
            }
        }
    }

    /// A string with escapes, decoded into fresh memory. It never gets longer than it is written.
    fn escaped(&mut self, from: usize) -> Result<&'static str, Bad> {
        let source = self.text.as_bytes();
        let mut end = self.at;
        while source.get(end).is_some_and(|b| *b != b'"') {
            end += if source[end] == b'\\' { 2 } else { 1 };
        }
        if end >= source.len() {
            return Err(Bad::Syntax);
        }
        let out = memory::zeros(end - from);
        let mut len = self.at - from;
        out[..len].copy_from_slice(&source[from..self.at]);
        loop {
            let b = self.peek();
            self.at += 1;
            let plain = match b {
                b'"' => break,
                0..0x20 => return Err(Bad::Syntax),
                b'\\' => {
                    let e = self.peek();
                    self.at += 1;
                    match e {
                        b'"' | b'\\' | b'/' => e,
                        b'b' => 8,
                        b'f' => 12,
                        b'n' => b'\n',
                        b'r' => b'\r',
                        b't' => b'\t',
                        b'u' => {
                            let c = self.unicode()?;
                            len += c.encode_utf8(&mut out[len..]).len();
                            continue;
                        }
                        _ => return Err(Bad::Syntax),
                    }
                }
                _ => b,
            };
            out[len] = plain;
            len += 1;
        }
        // Whole characters were copied from a valid text or encoded here.
        Ok(unsafe { core::str::from_utf8_unchecked(&out[..len]) })
    }

    fn hex(&mut self) -> Result<u32, Bad> {
        let mut n = 0;
        for _ in 0..4 {
            n = n * 16 + (self.peek() as char).to_digit(16).ok_or(Bad::Syntax)?;
            self.at += 1;
        }
        Ok(n)
    }

    /// The character after `\u`. Half of a pair on its own is not text.
    fn unicode(&mut self) -> Result<char, Bad> {
        let first = self.hex()?;
        if !(0xd800..0xdc00).contains(&first) {
            return char::from_u32(first).ok_or(Bad::Syntax);
        }
        self.need(b'\\')?;
        self.need(b'u')?;
        let second = self.hex()?;
        if !(0xdc00..0xe000).contains(&second) {
            return Err(Bad::Syntax);
        }
        char::from_u32(0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00)).ok_or(Bad::Syntax)
    }
}
