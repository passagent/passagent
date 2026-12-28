//! Memory is only ever taken, never given back: a check runs once.

const PAGE: usize = 65_536;

#[cfg(target_arch = "wasm32")]
fn take(bytes: usize) -> *mut u8 {
    unsafe extern "C" {
        static __heap_base: u8;
    }
    static mut NEXT: usize = 0;
    unsafe {
        let start = if NEXT == 0 { &raw const __heap_base as usize } else { NEXT }.next_multiple_of(16);
        let end = start + bytes;
        let have = core::arch::wasm32::memory_size(0) * PAGE;
        if end > have && core::arch::wasm32::memory_grow(0, (end - have).div_ceil(PAGE)) == usize::MAX {
            core::arch::wasm32::unreachable();
        }
        NEXT = end;
        start as *mut u8
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn take(bytes: usize) -> *mut u8 {
    let _ = (bytes, PAGE);
    unimplemented!("checks run in the sandbox")
}

/// Room for `len` values, filled with one.
pub fn room<T: Copy>(len: usize, value: T) -> &'static mut [T] {
    let ptr = take(len * size_of::<T>()).cast::<T>();
    unsafe {
        for i in 0..len {
            ptr.add(i).write(value);
        }
        core::slice::from_raw_parts_mut(ptr, len)
    }
}

/// Types whose zero is all bits zero.
pub trait Zero: Copy {}
impl Zero for u8 {}
impl Zero for u16 {}
impl Zero for u32 {}
impl Zero for i64 {}
impl Zero for bool {}

/// Room for `len` zeros. Fresh memory is zero already, so nothing is written.
pub fn zeros<T: Zero>(len: usize) -> &'static mut [T] {
    unsafe { core::slice::from_raw_parts_mut(take(len * size_of::<T>()).cast::<T>(), len) }
}
