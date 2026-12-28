//! A stock Rust check for the conformance suite. Parameters: rounds as u32, then the expected 32 bytes. It hashes the
//! artifact that many times over and compares.
#![no_std]

use sha2::{Digest, Sha256};

#[link(wasm_import_module = "host")]
unsafe extern "C" {
    fn params_read(dst: *mut u8, off: u32, len: u32);
    fn artifact_len() -> u32;
    fn artifact_read(dst: *mut u8, off: u32, len: u32);
    fn output(ptr: *const u8, len: u32);
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn check() -> i32 {
    let (mut params, mut work) = ([0u8; 36], [0u8; 256]);
    let len = unsafe {
        params_read(params.as_mut_ptr(), 0, 36);
        let len = artifact_len().min(256);
        artifact_read(work.as_mut_ptr(), 0, len);
        len as usize
    };
    let rounds = u32::from_le_bytes([params[0], params[1], params[2], params[3]]);
    let mut h: [u8; 32] = Sha256::digest(&work[..len]).into();
    for _ in 1..rounds {
        h = Sha256::digest(h).into();
    }
    unsafe { output(h.as_ptr(), 32) };
    i32::from(h[..] == params[4..])
}
