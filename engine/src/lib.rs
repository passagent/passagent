//! The sandbox: runs a check program over parameters, a work result and a seed, and gives one verdict.
//! `engine.wasm`, the build of this crate for `wasm32-unknown-unknown`, defines what a verdict is. A native build gives
//! the same verdicts faster.

pub mod hash;
pub mod run;
mod scan;

pub use run::{Run, Verdict};

#[cfg(target_arch = "wasm32")]
mod exports;
