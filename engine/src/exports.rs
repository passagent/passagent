//! What `engine.wasm` exports. The caller writes the inputs into buffers from `e_alloc`. Nothing is freed: a caller
//! makes a new instance for every run.

use crate::{Run, hash::Hash};
use std::{alloc::Layout, cell::RefCell};

thread_local! {
    static RUNS: RefCell<Vec<Run>> = const { RefCell::new(Vec::new()) };
}

unsafe fn bytes<'a>(ptr: *const u8, len: u32) -> &'a [u8] {
    if len == 0 { &[] } else { unsafe { core::slice::from_raw_parts(ptr, len as usize) } }
}

#[unsafe(no_mangle)]
pub extern "C" fn e_alloc(len: u32) -> *mut u8 {
    let layout = Layout::from_size_align(len.max(1) as usize, 8).expect("length");
    let ptr = unsafe { std::alloc::alloc(layout) };
    assert!(!ptr.is_null(), "the host is out of memory");
    ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn e_run_begin(
    check_ptr: *const u8, check_len: u32, params_ptr: *const u8, params_len: u32, artifact_ptr: *const u8, artifact_len: u32,
    seed_ptr: *const Hash, fuel_limit: u64,
) -> u32 {
    let run = unsafe {
        Run::new(bytes(check_ptr, check_len), bytes(params_ptr, params_len), bytes(artifact_ptr, artifact_len), *seed_ptr, fuel_limit)
    };
    RUNS.with_borrow_mut(|runs| {
        runs.push(run);
        runs.len() as u32 - 1
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn e_run_step(handle: u32, max_units: u64) -> i32 {
    RUNS.with_borrow_mut(|runs| i32::from(runs[handle as usize].step(max_units)))
}

/// Units used so far, for a progress display.
#[unsafe(no_mangle)]
pub extern "C" fn e_run_used(handle: u32) -> u64 {
    RUNS.with_borrow(|runs| runs[handle as usize].used())
}

/// The packed result of a finished run: status u8, 0, reason u16, score u64, units u64, output length u32, digest, output.
#[unsafe(no_mangle)]
pub extern "C" fn e_run_result(handle: u32) -> *const u8 {
    let packed = RUNS.with_borrow(|runs| {
        let v = runs[handle as usize].verdict().expect("the run is not finished");
        let mut out = vec![v.status, 0];
        out.extend_from_slice(&v.reason.to_le_bytes());
        out.extend_from_slice(&v.score.to_le_bytes());
        out.extend_from_slice(&v.units.to_le_bytes());
        out.extend_from_slice(&(v.output.len() as u32).to_le_bytes());
        out.extend_from_slice(&v.digest);
        out.extend_from_slice(&v.output);
        out
    });
    packed.leak().as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn e_run(
    check_ptr: *const u8, check_len: u32, params_ptr: *const u8, params_len: u32, artifact_ptr: *const u8, artifact_len: u32,
    seed_ptr: *const Hash, fuel_limit: u64,
) -> *const u8 {
    let handle = unsafe {
        e_run_begin(check_ptr, check_len, params_ptr, params_len, artifact_ptr, artifact_len, seed_ptr, fuel_limit)
    };
    e_run_step(handle, u64::MAX);
    e_run_result(handle)
}
