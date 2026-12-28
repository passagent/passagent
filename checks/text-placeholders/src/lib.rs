//! `text.placeholders`: every token occurs in the work, and every `{…}` group in the work is one of the tokens.
//! All tokens are searched in one pass (Aho and Corasick), so a long list costs no more than a short one.
#![no_std]

use common::{BAD_PARAMS, NOT_TEXT, Params, Passed, Say, work, zeros};

common::check!(judge);

/// The tokens as a tree of bytes. `next` has 256 entries for every node.
struct Search {
    next: &'static mut [u16],
    /// The node of the longest proper suffix that is in the tree too.
    suffix: &'static mut [u16],
    seen: &'static mut [bool],
    token: &'static mut [bool],
    order: &'static mut [u16],
    len: usize,
}

impl Search {
    fn new(nodes: usize) -> Search {
        Search {
            next: zeros(nodes * 256),
            suffix: zeros(nodes),
            seen: zeros(nodes),
            token: zeros(nodes),
            order: zeros(nodes),
            len: 1,
        }
    }
    fn add(&mut self, token: &str) {
        let mut at = 0;
        for b in token.bytes() {
            let slot = at * 256 + usize::from(b);
            if self.next[slot] == 0 {
                self.next[slot] = self.len as u16;
                self.len += 1;
            }
            at = usize::from(self.next[slot]);
        }
        self.token[at] = true;
    }
    /// The node of a text that is in the tree from its first byte. Works only before `link`.
    fn node(&self, text: &str) -> Option<usize> {
        text.bytes().try_fold(0, |at, b| match self.next[at * 256 + usize::from(b)] {
            0 => None,
            n => Some(usize::from(n)),
        })
    }
    /// Fills in where to go on after a byte that does not fit.
    fn link(&mut self) {
        let mut end = 0;
        for b in 0..256 {
            if self.next[b] != 0 {
                self.order[end] = self.next[b];
                end += 1;
            }
        }
        let mut i = 0;
        while i < end {
            let at = usize::from(self.order[i]);
            let back = usize::from(self.suffix[at]);
            for b in 0..256 {
                let (slot, other) = (at * 256 + b, self.next[back * 256 + b]);
                match self.next[slot] {
                    0 => self.next[slot] = other,
                    n => {
                        self.suffix[usize::from(n)] = other;
                        self.order[end] = n;
                        end += 1;
                    }
                }
            }
            i += 1;
        }
    }
    fn run(&mut self, text: &str) {
        let mut at = 0;
        for b in text.bytes() {
            // Every entry of `next` is the number of a node, so both places exist.
            unsafe {
                at = usize::from(*self.next.get_unchecked(at * 256 + usize::from(b)));
                *self.seen.get_unchecked_mut(at) = true;
            }
        }
        for i in (0..self.len - 1).rev() {
            let at = usize::from(self.order[i]);
            if self.seen[at] {
                self.seen[usize::from(self.suffix[at])] = true;
            }
        }
    }
}

/// The groups of a text: from `{` to the next `}` on the same line.
fn groups(text: &'static str) -> impl Iterator<Item = &'static str> {
    let mut from = None;
    text.bytes().enumerate().filter_map(move |(at, b)| {
        match b {
            b'{' if from.is_none() => from = Some(at),
            b'\n' => from = None,
            b'}' => return from.take().map(|from| &text[from..=at]),
            _ => {}
        }
        None
    })
}

fn judge(params: &Params, say: &mut Say) -> Passed {
    let Some(list) = params.text("placeholders") else { return say.text(BAD_PARAMS).fail() };
    let tokens = || list.split_whitespace();
    let Some(work) = work() else { return say.text(NOT_TEXT).fail() };
    let nodes = tokens().map(str::len).sum::<usize>() + 1;
    if nodes == 1 || nodes > 65_535 {
        return say.text(BAD_PARAMS).fail();
    }
    let mut search = Search::new(nodes);
    tokens().for_each(|t| search.add(t));
    let unknown = groups(work).find(|g| !search.node(g).is_some_and(|n| search.token[n]));
    let ends = zeros::<u32>(tokens().count());
    for (end, token) in ends.iter_mut().zip(tokens()) {
        *end = search.node(token).unwrap_or(0) as u32;
    }
    search.link();
    search.run(work);
    if let Some((_, token)) = ends.iter().zip(tokens()).find(|(end, _)| !search.seen[**end as usize]) {
        return say.name(token).text(" is missing").fail();
    }
    if let Some(group) = unknown {
        return say.name(group).text(" is not a known placeholder").fail();
    }
    match ends.len() {
        2 => say.text("Both placeholders kept").pass(),
        n => say.counted(n, " placeholder kept", " placeholders kept").pass(),
    }
}
