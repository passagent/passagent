//! `list.sorted`: each row is greater than the one before, and there are enough of them.
#![no_std]

use common::{BAD_PARAMS, NOT_TEXT, Params, Passed, Say, rows, work};
use core::cmp::Ordering;

common::check!(judge);

fn judge(params: &Params, say: &mut Say) -> Passed {
    let Some(min) = params.number("min") else { return say.text(BAD_PARAMS).fail() };
    let Some(work) = work() else { return say.text(NOT_TEXT).fail() };
    let (mut count, mut last) = (0, "");
    for row in rows(work) {
        // The bytes of UTF-8 sort like the code points they stand for. No row is empty, so the first one always fits.
        match row.cmp(last) {
            Ordering::Greater => {}
            Ordering::Equal => return say.name(row).text(" is there twice").fail(),
            Ordering::Less => return say.name(row).text(" is out of order").fail(),
        }
        count += 1;
        last = row;
    }
    if (count as u64) < min {
        return say.text("Only ").count(count).text(" of ").sum(i128::from(min)).text(if min == 1 { " entry" } else { " entries" }).fail();
    }
    say.counted(count, " entry", " entries").text(", in order").pass()
}
