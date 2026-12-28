//! What a guest needs besides its work: a place for the input, a place for the result, and the packed answer.
#![no_std]

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

pub const MOST: usize = 65_536;

/// `alloc` and `run` around a function that reads the input, writes the result and gives its length.
#[macro_export]
macro_rules! guest {
    ($run:path) => {
        static mut INPUT: [u8; $crate::MOST] = [0; $crate::MOST];
        static mut OUTPUT: [u8; $crate::MOST] = [0; $crate::MOST];

        #[unsafe(no_mangle)]
        pub extern "C" fn alloc(len: usize) -> *mut u8 {
            if len > $crate::MOST { core::ptr::null_mut() } else { (&raw mut INPUT).cast() }
        }

        #[unsafe(no_mangle)]
        pub extern "C" fn run(ptr: *const u8, len: usize) -> u64 {
            let len = unsafe { $run(core::slice::from_raw_parts(ptr, len), &mut *(&raw mut OUTPUT)) };
            (&raw const OUTPUT as usize as u64) << 32 | len as u64
        }
    };
}
