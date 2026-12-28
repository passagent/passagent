//! `list.phones`: every row is a phone number in international form, and there are as many as expected.
#![no_std]

use common::{BAD_PARAMS, NOT_TEXT, Params, Passed, Say, rows, work};

common::check!(judge);

/// `+`, a digit 1 to 9, then 7 to 14 more digits.
fn phone(row: &str) -> bool {
    match row.as_bytes() {
        [b'+', b'1'..=b'9', rest @ ..] => (7..=14).contains(&rest.len()) && rest.iter().all(u8::is_ascii_digit),
        _ => false,
    }
}

fn judge(params: &Params, say: &mut Say) -> Passed {
    let Some(expected) = params.number("rows") else { return say.text(BAD_PARAMS).fail() };
    let Some(work) = work() else { return say.text(NOT_TEXT).fail() };
    let mut count = 0;
    for row in rows(work) {
        count += 1;
        if !phone(row) {
            return say.text("Row ").plain(count as i64).text(" is not in international form").fail();
        }
    }
    if count as u64 != expected {
        say.text("Expected ").sum(i128::from(expected)).text(if expected == 1 { " row, found " } else { " rows, found " });
        return say.count(count).fail();
    }
    say.counted(count, " number", " numbers").text(" in form").pass()
}
