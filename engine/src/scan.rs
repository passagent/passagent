//! Reads the few facts the engine needs from a module before the interpreter sees it: what it asks for at load, how
//! many locals it declares, and its start function. A module with a start function is rewritten so that the start
//! function is an export: then it can run in slices and be metered like any other call.
//! Whatever this reader does not understand is rejected, the same on every host.

pub struct Facts {
    /// Bytes of the first memory at load.
    pub memory: u64,
    /// Elements of each table at load.
    pub tables: Vec<u64>,
    /// Local variables declared by all functions together.
    pub locals: u64,
    pub start: Option<Start>,
}

pub struct Start {
    pub export: String,
    pub module: Vec<u8>,
}

struct Reader<'a> {
    data: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Reader { data, at: 0 }
    }
    fn done(&self) -> bool {
        self.at >= self.data.len()
    }
    fn byte(&mut self) -> Option<u8> {
        let b = *self.data.get(self.at)?;
        self.at += 1;
        Some(b)
    }
    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.at.checked_add(len)?;
        let out = self.data.get(self.at..end)?;
        self.at = end;
        Some(out)
    }
    fn u32(&mut self) -> Option<u32> {
        let mut out = 0u64;
        for i in 0..5 {
            let b = self.byte()?;
            out |= u64::from(b & 0x7f) << (7 * i);
            if b & 0x80 == 0 {
                return u32::try_from(out).ok();
            }
        }
        None
    }
    /// The type of a reference: one byte, or a prefix and a heap type.
    fn ref_type(&mut self) -> Option<()> {
        if matches!(self.byte()?, 0x63 | 0x64) {
            while self.byte()? & 0x80 != 0 {}
        }
        Some(())
    }
    fn limits(&mut self) -> Option<u64> {
        let flags = self.byte()?;
        if flags > 1 {
            return None;
        }
        let min = self.u32()?;
        if flags == 1 {
            self.u32()?;
        }
        Some(u64::from(min))
    }
}

fn leb(mut n: u32, out: &mut Vec<u8>) {
    while n >= 0x80 {
        out.push(n as u8 | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

pub fn scan(module: &[u8]) -> Option<Facts> {
    let mut facts = Facts { memory: 0, tables: Vec::new(), locals: 0, start: None };
    let mut r = Reader::new(module);
    if r.take(8)? != b"\0asm\x01\0\0\0" {
        return None;
    }
    let mut sections: Vec<(u8, &[u8])> = Vec::new();
    while !r.done() {
        let id = r.byte()?;
        let len = r.u32()? as usize;
        sections.push((id, r.take(len)?));
    }
    let mut start = None;
    for &(id, body) in &sections {
        let mut s = Reader::new(body);
        match id {
            4 => {
                for _ in 0..s.u32()? {
                    s.ref_type()?;
                    facts.tables.push(s.limits()?);
                }
            }
            5 => {
                for _ in 0..s.u32()? {
                    facts.memory = facts.memory.max(s.limits()? * 65_536);
                }
            }
            8 => start = Some(s.u32()?),
            10 => {
                for _ in 0..s.u32()? {
                    let len = s.u32()? as usize;
                    let mut f = Reader::new(s.take(len)?);
                    for _ in 0..f.u32()? {
                        facts.locals += u64::from(f.u32()?);
                        f.ref_type()?;
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(index) = start {
        facts.start = export_start(&sections, index);
    }
    Some(facts)
}

/// The module without its start section and with one export more. None when it exports nothing: such a module lacks
/// the exports a check or a guest needs, so it never runs.
fn export_start(sections: &[(u8, &[u8])], index: u32) -> Option<Start> {
    let exports = sections.iter().find(|s| s.0 == 7)?.1;
    let mut r = Reader::new(exports);
    let count = r.u32()?;
    let rest = &exports[r.at..];
    let mut names = Vec::new();
    for _ in 0..count {
        let len = r.u32()? as usize;
        names.push(r.take(len)?);
        r.byte()?;
        r.u32()?;
    }
    let mut export = String::from("start");
    while names.contains(&export.as_bytes()) {
        export.push('_');
    }
    let mut module = b"\0asm\x01\0\0\0".to_vec();
    for &(id, body) in sections {
        if id == 8 {
            continue;
        }
        let mut changed = Vec::new();
        let body = if id == 7 {
            leb(count.checked_add(1)?, &mut changed);
            changed.extend_from_slice(rest);
            leb(export.len() as u32, &mut changed);
            changed.extend_from_slice(export.as_bytes());
            changed.push(0);
            leb(index, &mut changed);
            &changed
        } else {
            body
        };
        module.push(id);
        leb(body.len() as u32, &mut module);
        module.extend_from_slice(body);
    }
    Some(Start { export, module })
}
