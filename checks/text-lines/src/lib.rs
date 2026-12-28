//! `text.lines`: no line is longer than the limit.
#![no_std]

use common::{BAD_PARAMS, NOT_TEXT, Params, Passed, Say, host, rows, work};

common::check!(judge);

fn judge(params: &Params, say: &mut Say) -> Passed {
    let Some(limit) = params.number("maxLen") else { return say.text(BAD_PARAMS).fail() };
    let Some(work) = work() else { return say.text(NOT_TEXT).fail() };
    let (mut count, mut longest, mut over) = (0, 0, None);
    for line in rows(work) {
        count += 1;
        let len = line.chars().count();
        longest = longest.max(len);
        if len as u64 > limit && over.is_none() {
            over = Some((count, len));
        }
    }
    host::set_score(longest as u64);
    match over {
        _ if count == 0 => say.text("There are no lines").fail(),
        Some((line, len)) => say.text("Line ").plain(line as i64).text(" has ").counted(len, " character", " characters").fail(),
        None => say.counted(count, " line", " lines").text(", longest ").count(longest).pass(),
    }
}
