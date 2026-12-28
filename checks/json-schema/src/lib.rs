//! `json.schema`: one JSON object in which each named field exists with its type. Other fields are allowed.
#![no_std]

use common::{
    NOT_TEXT, Params, Passed, Say,
    json::{self, Bad, Value},
    room, work, zeros,
};

common::check!(judge);

#[derive(Clone, Copy)]
struct Member {
    object: u32,
    hash: u32,
    key: &'static str,
    value: Value,
}

/// All members of all objects, found by object and key.
struct Table {
    slots: &'static mut [u32],
    members: &'static mut [Member],
    len: usize,
    twice: &'static str,
}

fn hash(object: u32, key: &str) -> u32 {
    let start = 0x811c_9dc5 ^ object.wrapping_mul(0x9e37_79b1);
    let h = key.bytes().fold(start, |h, b| (h ^ u32::from(b)).wrapping_mul(0x0100_0193));
    h ^ h >> 15
}

impl Table {
    /// The slot of a member: where it is, or where it would go.
    fn slot(&self, object: u32, key: &str) -> (usize, u32) {
        let (hash, mask) = (hash(object, key), self.slots.len() - 1);
        let mut at = hash as usize & mask;
        loop {
            match self.slots[at] {
                0 => return (at, hash),
                n => {
                    let m = &self.members[n as usize - 1];
                    if m.hash == hash && m.object == object && m.key == key {
                        return (at, hash);
                    }
                }
            }
            at = (at + 1) & mask;
        }
    }
    fn find(&self, key: &str) -> Option<Value> {
        match self.slots[self.slot(0, key).0] {
            0 => None,
            n => Some(self.members[n as usize - 1].value),
        }
    }
}

impl json::Members for Table {
    fn member(&mut self, object: u32, key: &'static str, value: Value) -> bool {
        let (at, hash) = self.slot(object, key);
        if self.slots[at] != 0 {
            self.twice = key;
            return false;
        }
        self.members[self.len] = Member { object, hash, key, value };
        self.len += 1;
        self.slots[at] = self.len as u32;
        true
    }
}

/// `YYYY-MM-DD`, a day that exists.
fn date(text: &str) -> bool {
    let b = text.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let part = |from: usize, to: usize| common::number(text.get(from..to)?);
    let (Some(year), Some(month), Some(day)) = (part(0, 4), part(5, 7), part(8, 10)) else { return false };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 => 28 + u64::from(leap),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return false,
    };
    (1..=days).contains(&day)
}

/// The types and how a sentence names them.
const TYPES: [(&str, &str); 5] =
    [("text", "text"), ("number", "a number"), ("integer", "an integer"), ("date", "a date"), ("boolean", "a boolean")];

fn fits(kind: usize, value: Value) -> bool {
    match (kind, value) {
        (0, Value::Text(t)) => !t.is_empty(),
        (1, Value::Number(_)) => true,
        (2, Value::Number(raw)) => !raw.bytes().any(|b| matches!(b, b'.' | b'e' | b'E')),
        (3, Value::Text(t)) => date(t),
        (4, Value::Boolean) => true,
        _ => false,
    }
}

fn judge(params: &Params, say: &mut Say) -> Passed {
    let fields = || {
        params.text("fields").unwrap_or("").split_whitespace().map(|f| {
            let (name, kind) = f.rsplit_once(':')?;
            Some((name, TYPES.iter().position(|t| t.0 == kind)?)).filter(|f| !f.0.is_empty())
        })
    };
    let count = fields().count();
    if count == 0 || fields().any(|f| f.is_none()) {
        return say.text("Every field needs a type, like total:number").fail();
    }
    let Some(work) = work() else { return say.text(NOT_TEXT).fail() };
    // A member takes at least five characters: two quotes, a colon, a value, and a comma or a bracket.
    let most = work.len() / 5 + 1;
    let none = Member { object: 0, hash: 0, key: "", value: Value::Null };
    let mut table = Table { slots: zeros((most * 2).next_power_of_two()), members: room(most, none), len: 0, twice: "" };
    match json::parse(work, &mut table) {
        Err(Bad::Syntax) => return say.text("This is not valid JSON").fail(),
        Err(Bad::Deep) => return say.text("This is nested more than 32 deep").fail(),
        Err(Bad::Stopped) => return say.name(table.twice).text(" is there twice").fail(),
        Ok(Value::Object) => {}
        Ok(_) => return say.text("Expected one object").fail(),
    }
    for (name, kind) in fields().flatten() {
        match table.find(name) {
            None => return say.name(name).text(" is missing").fail(),
            Some(value) if !fits(kind, value) => return say.name(name).text(" must be ").text(TYPES[kind].1).fail(),
            Some(_) => {}
        }
    }
    for (i, (name, _)) in fields().flatten().enumerate() {
        if i > 0 {
            say.text(if i + 1 == count { " and " } else { ", " });
        }
        say.name(name);
    }
    say.text(if count == 1 { " fits" } else { " all fit" }).pass()
}
