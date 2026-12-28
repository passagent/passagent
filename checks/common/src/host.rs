//! The host functions of `check.v1`.

use crate::memory;

mod raw {
    #[link(wasm_import_module = "host")]
    unsafe extern "C" {
        pub fn params_len() -> usize;
        pub fn params_read(dst: *mut u8, off: usize, len: usize);
        pub fn artifact_len() -> usize;
        pub fn artifact_read(dst: *mut u8, off: usize, len: usize);
        pub fn seed(dst: *mut u8);
        pub fn output(ptr: *const u8, len: usize);
        pub fn set_score(score: u64);
        pub fn fuel_used() -> u64;
        pub fn guest_load(src: u32, off: usize, len: usize) -> i32;
        pub fn guest_call(handle: i32, in_ptr: *const u8, in_len: usize, out_ptr: *mut u8, out_cap: usize, limit: u64) -> i64;
    }
}

pub fn params() -> &'static [u8] {
    unsafe {
        let to = memory::zeros(raw::params_len());
        raw::params_read(to.as_mut_ptr(), 0, to.len());
        to
    }
}

pub fn work() -> &'static [u8] {
    unsafe {
        let to = memory::zeros(raw::artifact_len());
        raw::artifact_read(to.as_mut_ptr(), 0, to.len());
        to
    }
}

pub fn seed() -> [u8; 32] {
    let mut seed = [0; 32];
    unsafe { raw::seed(seed.as_mut_ptr()) };
    seed
}

pub fn output(text: &[u8]) {
    unsafe { raw::output(text.as_ptr(), text.len()) }
}

pub fn set_score(score: u64) {
    unsafe { raw::set_score(score) }
}

/// A module running as a guest.
#[derive(Clone, Copy)]
pub struct Guest(i32);

/// Why a guest call gave no result.
#[derive(Clone, Copy, PartialEq)]
pub enum Failed {
    Trapped,
    OutOfFuel,
    TooMuch,
}

impl Guest {
    /// The work as a guest.
    pub fn work() -> Option<Guest> {
        Guest::from(unsafe { raw::guest_load(0, 0, raw::artifact_len()) })
    }
    /// A module in the check's own memory.
    pub fn load(module: &[u8]) -> Option<Guest> {
        Guest::from(unsafe { raw::guest_load(2, module.as_ptr() as usize, module.len()) })
    }
    fn from(handle: i32) -> Option<Guest> {
        (handle >= 0).then_some(Guest(handle))
    }
    /// Runs the guest on `input`. Gives the length of its result and the fuel the call used. Never inlined, so that
    /// every call is measured by the same instructions.
    #[inline(never)]
    pub fn call(self, input: &[u8], out: &mut [u8], limit: u64) -> (Result<usize, Failed>, u64) {
        unsafe {
            let before = raw::fuel_used();
            let len = raw::guest_call(self.0, input.as_ptr(), input.len(), out.as_mut_ptr(), out.len(), limit);
            let used = raw::fuel_used() - before;
            let result = match len {
                0.. => Ok(len as usize),
                -3 => Err(Failed::OutOfFuel),
                -4 => Err(Failed::TooMuch),
                _ => Err(Failed::Trapped),
            };
            (result, used)
        }
    }
}
