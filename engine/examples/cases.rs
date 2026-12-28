//! The conformance suite. Runs every case in the native build, in one go and in slices, checks what the design says must
//! hold, and writes `cases/cases.json`, which the tests run through `engine.wasm`.
//! `cargo run --release --example cases` (tools/build-engine.sh --cases builds the sha check first)

use sandbox_engine::{Run, hash::sha256};
use std::fmt::Write;

const HOST: &str = r#"
  (import "host" "params_len" (func $params_len (result i32)))
  (import "host" "params_read" (func $params_read (param i32 i32 i32)))
  (import "host" "artifact_len" (func $artifact_len (result i32)))
  (import "host" "artifact_read" (func $artifact_read (param i32 i32 i32)))
  (import "host" "seed" (func $seed (param i32)))
  (import "host" "output" (func $output (param i32 i32)))
  (import "host" "set_score" (func $set_score (param i64)))
  (import "host" "fuel_used" (func $fuel_used (result i64)))
  (import "host" "guest_load" (func $guest_load (param i32 i32 i32) (result i32)))
  (import "host" "guest_call" (func $guest_call (param i32 i32 i32 i32 i32 i64) (result i64)))"#;

struct Case {
    name: String,
    check: Vec<u8>,
    params: Vec<u8>,
    artifact: Vec<u8>,
    fuel: u64,
    status: u8,
    reason: u16,
    score: Option<u64>,
    output: Option<Vec<u8>>,
}

fn wat(text: &str) -> Vec<u8> {
    wat::parse_str(text).unwrap_or_else(|e| panic!("{e}\n{text}"))
}

/// A check with every host function imported, one page of memory, and this body.
fn check(body: &str) -> Vec<u8> {
    with("", body)
}

fn with(items: &str, body: &str) -> Vec<u8> {
    wat(&format!(
        r#"(module {HOST} (memory (export "memory") 1) {items}
        (func (export "check") (result i32) (local $i i32) (local $a i64) (local $b i64) {body}))"#
    ))
}

/// A guest whose `alloc` always gives 1024.
fn guest(items: &str, run: &str) -> Vec<u8> {
    wat(&format!(
        r#"(module (memory (export "memory") 1) {items}
        (func (export "alloc") (param i32) (result i32) (i32.const 1024))
        (func (export "run") (param $p i32) (param $n i32) (result i64) {run}))"#
    ))
}

/// Packs a pointer and a length as `run` returns them.
fn packed(ptr: &str, len: &str) -> String {
    format!("(i64.or (i64.shl (i64.extend_i32_u {ptr}) (i64.const 32)) (i64.extend_i32_u {len}))")
}

fn counting(rounds: u32) -> String {
    format!("(loop $l (br_if $l (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (i32.const {rounds}))))")
}

/// Loads the artifact as a guest and calls it with the first 5 bytes of memory; the score is the answer.
fn calls(limit: u64) -> String {
    format!(
        r#"(if (i32.lt_s (local.tee $i (call $guest_load (i32.const 0) (i32.const 0) (call $artifact_len))) (i32.const 0))
          (then (call $set_score (i64.extend_i32_s (local.get $i))) (return (i32.const 0))))
        (local.set $a (call $guest_call (local.get $i) (i32.const 0) (i32.const 5) (i32.const 4096) (i32.const 256) (i64.const {limit})))
        (call $set_score (local.get $a))
        (i64.ge_s (local.get $a) (i64.const 0))"#
    )
}

fn cases() -> Vec<Case> {
    let mut list: Vec<Case> = Vec::new();
    let mut add = |name: &str, check: Vec<u8>, params: &[u8], artifact: Vec<u8>, fuel: u64, status: u8, reason: u16| {
        list.push(Case { name: name.into(), check, params: params.into(), artifact, fuel, status, reason, score: None, output: None });
    };
    const G: u64 = 1_000_000_000;
    let m1 = Some(-1i64 as u64);

    // The 22 cases of the build plan.
    let echo = guest("", &packed("(local.get $p)", "(local.get $n)"));
    let spin = guest("", "(loop $l (br $l)) (unreachable)");
    add("loop_1e6", check(&format!("{} (i32.const 1)", counting(1_000_000))), b"", vec![], G, 1, 0);
    add("loop_5e7", check(&format!("{} (i32.const 1)", counting(50_000_000))), b"", vec![], G, 1, 0);
    add("loop_out_of_fuel", check(&format!("{} (i32.const 1)", counting(1_000_000))), b"", vec![], 1_000_000, 2, 2);
    let recurse = |depth: u32| {
        with(
            "(func $down (param i32) (result i32) (if (result i32) (i32.eqz (local.get 0)) (then (i32.const 0))
               (else (i32.add (i32.const 1) (call $down (i32.sub (local.get 0) (i32.const 1)))))))",
            &format!("(i32.eq (call $down (i32.const {depth})) (i32.const {depth}))"),
        )
    };
    for depth in [100, 900, 998] {
        add(&format!("recurse_{depth}"), recurse(depth), b"", vec![], G, 1, 0);
    }
    for depth in [999, 1000, 1001, 5000, 100_000] {
        add(&format!("recurse_{depth}"), recurse(depth), b"", vec![], G, 2, 3);
    }
    let grow = "(loop $l (br_if $l (i32.ne (memory.grow (i32.const 1)) (i32.const -1))))
      (i32.store (i32.const 0) (memory.size)) (call $output (i32.const 0) (i32.const 4)) (i32.const 1)";
    add("grow_to_cap", check(grow), b"", vec![], G, 1, 0);
    add("float_rejected", check("(drop (f32.add (f32.const 1) (f32.const 2))) (i32.const 1)"), b"", vec![], G, 2, 10);
    add("guest_ok", check(&calls(G)), b"", echo.clone(), G, 1, 0);
    add("guest_sub_fuel_out", check(&calls(100_000)), b"", spin.clone(), G, 2, 1);
    add("guest_trap", check(&calls(G)), b"", guest("", "(unreachable)"), G, 2, 1);
    let importing = wat(r#"(module (import "host" "params_len" (func (result i32))) (memory (export "memory") 1)
      (func (export "alloc") (param i32) (result i32) (i32.const 0)) (func (export "run") (param i32 i32) (result i64) (i64.const 0)))"#);
    add("guest_with_imports", check(&calls(G)), b"", importing, G, 2, 1);
    add("guest_not_wasm", check(&calls(G)), b"", b"nope".to_vec(), G, 2, 1);
    add("guest_global_fuel_out", check(&calls(G)), b"", spin.clone(), 1_000_000, 2, 2);
    let sha = std::fs::read("cases/sha.wasm").expect("cases/sha.wasm: run tools/build-engine.sh --cases");
    let rounds = |n: u32| {
        let mut h = sha256(&[b"hello"]);
        (1..n).for_each(|_| h = sha256(&[&h]));
        [&n.to_le_bytes()[..], &h].concat()
    };
    add("rust_sha_1", sha.clone(), &rounds(1), b"hello".to_vec(), G, 1, 0);
    add("rust_sha_20000", sha.clone(), &rounds(20_000), b"hello".to_vec(), G, 1, 0);
    let mut wrong = rounds(1);
    wrong[35] ^= 1;
    add("rust_sha_fail", sha, &wrong, b"hello".to_vec(), G, 2, 1);

    // The host functions.
    add("params", check("(call $params_read (i32.const 8) (i32.const 1) (i32.const 3)) (call $output (i32.const 8) (call $params_len)) (i32.const 1)"), b"abcd", vec![], G, 1, 0);
    add("params_out_of_range", check("(call $params_read (i32.const 0) (i32.const 2) (i32.const 3)) (i32.const 1)"), b"abcd", vec![], G, 2, 4);
    add("artifact", check("(call $artifact_read (i32.const 65532) (i32.const 0) (i32.const 4)) (call $output (i32.const 65532) (call $artifact_len)) (i32.const 1)"), b"", b"work".to_vec(), G, 1, 0);
    add("artifact_out_of_memory", check("(call $artifact_read (i32.const 65533) (i32.const 0) (i32.const 4)) (i32.const 1)"), b"", b"work".to_vec(), G, 2, 4);
    add("artifact_negative_length", check("(call $artifact_read (i32.const 0) (i32.const 0) (i32.const -1)) (i32.const 1)"), b"", b"work".to_vec(), G, 2, 4);
    add("seed", check("(call $seed (i32.const 16)) (call $output (i32.const 16) (i32.const 32)) (i32.const 1)"), b"", vec![], G, 1, 0);
    add("seed_out_of_memory", check("(call $seed (i32.const 65505)) (i32.const 1)"), b"", vec![], G, 2, 4);
    let text = r#"(data (i32.const 0) "firstsecond")"#;
    add("output_last_wins", with(text, "(call $output (i32.const 0) (i32.const 5)) (call $output (i32.const 5) (i32.const 6)) (i32.const 1)"), b"", vec![], G, 1, 0);
    add("output_and_score_on_fail", with(text, "(call $output (i32.const 0) (i32.const 5)) (call $set_score (i64.const -1)) (i32.const 0)"), b"", vec![], G, 2, 1);
    add("output_4096", check("(call $output (i32.const 0) (i32.const 4096)) (i32.const 1)"), b"", vec![], G, 1, 0);
    add("output_too_long", check("(call $output (i32.const 0) (i32.const 4097)) (i32.const 1)"), b"", vec![], G, 2, 4);
    add("output_out_of_memory", check("(call $output (i32.const 65535) (i32.const 2)) (i32.const 1)"), b"", vec![], G, 2, 4);
    add("dropped_on_trap", with(text, "(call $output (i32.const 0) (i32.const 5)) (call $set_score (i64.const 7)) (unreachable)"), b"", vec![], G, 2, 3);
    add("dropped_on_bad_return", with(text, "(call $output (i32.const 0) (i32.const 5)) (call $set_score (i64.const 7)) (i32.const 2)"), b"", vec![], G, 2, 4);
    add("fuel_used", check(&format!("(local.set $a (call $fuel_used)) {} (call $set_score (i64.sub (call $fuel_used) (local.get $a))) (i32.const 1)", counting(1000))), b"", vec![], G, 1, 0);
    let copying = |len: u32| format!("(local.set $a (call $fuel_used)) (call $artifact_read (i32.const 0) (i32.const 0) (i32.const {len})) (call $set_score (i64.sub (call $fuel_used) (local.get $a))) (i32.const 1)");
    for len in [0, 1, 64, 65, 60_000] {
        add(&format!("copy_{len}"), check(&copying(len)), b"", vec![7; 60_000], G, 1, 0);
    }
    add("copy_out_of_fuel", check(&copying(60_000)), b"", vec![7; 60_000], 500, 2, 2);

    // The shape of a check.
    add("no_check", wat(r#"(module (memory (export "memory") 1))"#), b"", vec![], G, 2, 4);
    add("no_memory", wat(r#"(module (func (export "check") (result i32) (i32.const 1)))"#), b"", vec![], G, 2, 4);
    add("check_takes_a_parameter", wat(r#"(module (memory (export "memory") 1) (func (export "check") (param i32) (result i32) (i32.const 1)))"#), b"", vec![], G, 2, 4);
    add("unknown_import", wat(r#"(module (import "host" "time" (func (result i64))) (memory (export "memory") 1) (func (export "check") (result i32) (i32.const 1)))"#), b"", vec![], G, 2, 4);
    add("import_of_another_type", wat(r#"(module (import "host" "seed" (func (param i64))) (memory (export "memory") 1) (func (export "check") (result i32) (i32.const 1)))"#), b"", vec![], G, 2, 4);
    add("imported_memory", wat(r#"(module (import "host" "memory" (memory 1)) (export "memory" (memory 0)) (func (export "check") (result i32) (i32.const 1)))"#), b"", vec![], G, 2, 4);
    add("empty_check", vec![], b"", vec![], G, 2, 10);
    add("not_wasm", b"\0asm\x01\0\0\0\x0a\x01".to_vec(), b"", vec![], G, 2, 10);
    let shaped = |memory: &str, items: &str, body: &str| wat(&format!(r#"(module (memory (export "memory") {memory}) {items} (func (export "check") (result i32) {body}))"#));
    add("memory_at_cap", shaped("1024", "", "(i32.eq (memory.grow (i32.const 1)) (i32.const -1))"), b"", vec![], G, 1, 0);
    add("memory_over_cap", shaped("1025", "", "(i32.const 1)"), b"", vec![], G, 2, 10);
    add("memory_own_maximum", shaped("1 2", "", "(drop (memory.grow (i32.const 1))) (i32.eq (memory.grow (i32.const 1)) (i32.const -1))"), b"", vec![], G, 1, 0);
    add("table_at_cap", shaped("1", "(table 65536 funcref)", "(i32.eq (table.grow 0 (ref.null func) (i32.const 1)) (i32.const -1))"), b"", vec![], G, 1, 0);
    add("table_over_cap", shaped("1", "(table 65537 funcref)", "(i32.const 1)"), b"", vec![], G, 2, 10);
    add("table_grow_to_cap", shaped("1", "(table 0 funcref)", "(loop $l (br_if $l (i32.ne (table.grow 0 (ref.null func) (i32.const 4096)) (i32.const -1)))) (i32.eq (table.size 0) (i32.const 65536))"), b"", vec![], G, 1, 0);
    add("tables", shaped("1", "(table $a 5000 funcref) (table $b 5000 funcref) (elem $e func $f $f $f) (func $f)",
        "(table.init $a $e (i32.const 10) (i32.const 0) (i32.const 3)) (table.fill $b (i32.const 0) (ref.func $f) (i32.const 5000)) (table.copy $a $b (i32.const 100) (i32.const 0) (i32.const 4900))
         (table.copy $a $a (i32.const 0) (i32.const 100) (i32.const 4900)) (elem.drop $e) (i32.eqz (ref.is_null (table.get $a (i32.const 4000))))"), b"", vec![], G, 1, 0);
    add("bulk_memory", shaped("16", r#"(data $d "0123456789")"#,
        "(memory.init $d (i32.const 100) (i32.const 0) (i32.const 10)) (data.drop $d) (memory.fill (i32.const 65536) (i32.const 7) (i32.const 900000)) (memory.copy (i32.const 0) (i32.const 65536) (i32.const 900000))
         (i32.eq (i32.load8_u (i32.const 899999)) (i32.const 7))"), b"", vec![], G, 1, 0);
    add("features_on", shaped("1", "(global $g (export \"g\") (mut i32) (i32.const 1)) (func $two (result i32 i32) (i32.const 3) (i32.const -3))",
        "(global.set $g (i32.extend8_s (i32.const 0xff))) (i32.add (call $two)) (i32.add (i32.add (global.get $g) (i32.const 2)))"), b"", vec![], G, 1, 0);
    for (name, items, body) in [
        ("simd_rejected", "", "(drop (v128.const i64x2 0 0)) (i32.const 1)"),
        ("tail_call_rejected", "(func $f (result i32) (i32.const 1))", "(return_call $f)"),
        ("multi_memory_rejected", "(memory 1)", "(i32.const 1)"),
        ("memory64_rejected", "(table i64 1 funcref)", "(i32.const 1)"),
        ("extended_const_rejected", "(global i32 (i32.add (i32.const 1) (i32.const 2)))", "(i32.const 1)"),
        ("threads_rejected", "", "(i32.atomic.load (i32.const 0))"),
        ("wide_arithmetic_rejected", "", "(i64.add128 (i64.const 0) (i64.const 0) (i64.const 0) (i64.const 0)) (drop) (drop) (i32.const 1)"),
        ("float_type_rejected", "(func (param f64))", "(i32.const 1)"),
        ("float_global_rejected", "(global f32 (f32.const 0))", "(i32.const 1)"),
        ("wrong_types_rejected", "", "(i64.const 1)"),
    ] {
        add(name, shaped("1", items, body), b"", vec![], G, 2, 10);
    }
    let many = |functions: usize, locals: u32| shaped("1", &format!("(func (local {})) ", "i32 ".repeat(locals as usize)).repeat(functions), "(i32.const 1)");
    add("locals_at_cap", many(50, 20_000), b"", vec![], G, 1, 0);
    add("locals_over_cap", many(51, 20_000), b"", vec![], G, 2, 10);
    add("too_many_functions", shaped("1", &"(func (result i32) (i32.add (i32.const 1) (i32.const 2)))".repeat(10_001), "(i32.const 1)"), b"", vec![], G, 2, 10);

    // Traps, and a start function.
    add("divide_by_zero", check("(i32.div_s (i32.const 1) (local.get $i))"), b"", vec![], G, 2, 3);
    add("divide_overflow", check("(i32.div_s (i32.const 0x80000000) (i32.const -1))"), b"", vec![], G, 2, 3);
    add("load_out_of_bounds", check("(i32.load (i32.const 65533))"), b"", vec![], G, 2, 3);
    add("null_call", shaped("1", "(table 1 funcref) (type $t (func (result i32)))", "(call_indirect (type $t) (i32.const 0))"), b"", vec![], G, 2, 3);
    add("data_out_of_bounds", shaped("1", "(data (i32.const 65535) \"ab\")", "(i32.const 1)"), b"", vec![], G, 2, 3);
    add("elements_out_of_bounds", shaped("1", "(table 1 funcref) (func $f) (elem (i32.const 1) $f)", "(i32.const 1)"), b"", vec![], G, 2, 3);
    add("start", with("(func $s (i32.store (i32.const 0) (i32.const 1))) (start $s)", "(i32.load (i32.const 0))"), b"", vec![], G, 1, 0);
    add("start_export_name_taken", with("(func $s (i32.store (i32.const 0) (i32.const 1))) (func (export \"start\")) (func (export \"start_\") (unreachable)) (start $s)", "(i32.load (i32.const 0))"), b"", vec![], G, 1, 0);
    add("start_traps", with("(func $s (unreachable)) (start $s)", "(i32.const 1)"), b"", vec![], G, 2, 3);
    add("start_out_of_fuel", with("(func $s (loop $l (br $l))) (start $s)", "(i32.const 1)"), b"", vec![], 100_000, 2, 2);
    add("start_calls_a_guest", with("(global $g (mut i64) (i64.const 0)) (func $s (global.set $g (call $guest_call (call $guest_load (i32.const 0) (i32.const 0) (call $artifact_len)) (i32.const 0) (i32.const 5) (i32.const 4096) (i32.const 256) (i64.const 100000)))) (start $s)",
        "(i64.eq (global.get $g) (i64.const 5))"), b"", echo.clone(), G, 1, 0);
    add("start_of_a_wrong_type", b"\0asm\x01\0\0\0\x01\x05\x01\x60\x00\x01\x7f\x03\x02\x01\x00\x05\x03\x01\x00\x01\x07\x12\x02\x06memory\x02\x00\x05check\x00\x00\x08\x01\x00\x0a\x06\x01\x04\x00\x41\x01\x0b".to_vec(), b"", vec![], G, 2, 10);
    add("no_fuel", check("(i32.const 1)"), b"", vec![], 0, 2, 2);

    // Guests.
    let load = |src: u32, off: &str, len: &str| format!("(local.set $i (call $guest_load (i32.const {src}) {off} {len})) (call $set_score (i64.extend_i32_s (local.get $i))) (i32.const 1)");
    let whole = |src: u32, len: &str| load(src, "(i32.const 0)", len);
    add("guest_from_params", check(&whole(1, "(call $params_len)")), &echo, vec![], G, 1, 0);
    add("guest_from_memory", check(&format!("(call $artifact_read (i32.const 3000) (i32.const 0) (call $artifact_len)) {}", load(2, "(i32.const 3000)", "(call $artifact_len)"))), b"", echo.clone(), G, 1, 0);
    add("guest_load_unknown_source", check(&whole(3, "(i32.const 0)")), b"", echo.clone(), G, 2, 4);
    add("guest_load_out_of_range", check(&whole(0, "(i32.const 100000)")), b"", echo.clone(), G, 2, 4);
    let five = "(loop $l (local.set $a (i64.extend_i32_s (call $guest_load (i32.const 0) (i32.const 0) (call $artifact_len)))) (br_if $l (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (i32.const N))))
        (call $set_score (local.get $a)) (i32.const 1)";
    add("guest_fourth", check(&five.replace("const N", "const 4")), b"", echo.clone(), G, 1, 0);
    add("guest_fifth", check(&five.replace("const N", "const 5")), b"", echo.clone(), G, 1, 0);
    let artifact = |module: Vec<u8>| (check(&whole(0, "(call $artifact_len)")), module);
    let refused = [
        ("guest_without_run", wat(r#"(module (memory (export "memory") 1) (func (export "alloc") (param i32) (result i32) (i32.const 0)))"#)),
        ("guest_run_of_another_type", wat(r#"(module (memory (export "memory") 1) (func (export "alloc") (param i32) (result i32) (i32.const 0)) (func (export "run") (param i32 i32) (result i32) (i32.const 0)))"#)),
        ("guest_float", guest("(func (result f32) (f32.const 1))", "(i64.const 0)")),
        ("guest_memory_over_cap", wat(r#"(module (memory (export "memory") 257) (func (export "alloc") (param i32) (result i32) (i32.const 0)) (func (export "run") (param i32 i32) (result i64) (i64.const 0)))"#)),
        ("guest_table_over_cap", guest("(table 65537 funcref)", "(i64.const 0)")),
        ("guest_start_traps", guest("(func $s (unreachable)) (start $s)", "(i64.const 0)")),
        ("guest_data_out_of_bounds", guest("(data (i32.const 65535) \"ab\")", "(i64.const 0)")),
        ("guest_empty", vec![]),
    ];
    for (name, module) in refused {
        let (c, a) = artifact(module);
        add(name, c, b"", a, G, 1, 0);
    }
    let mut long = guest("", "(i64.const 0)");
    long.push(0);
    let pad = (1 << 20) + 1 - long.len() - 3;
    long.extend([(pad & 0x7f) as u8 | 0x80, (pad >> 7 & 0x7f) as u8 | 0x80, (pad >> 14) as u8]);
    long.push(1);
    long.resize((1 << 20) + 1, b'x');
    add("guest_over_a_mebibyte", artifact(vec![]).0, b"", long.clone(), G, 1, 0);
    long.pop();
    let pad = pad - 1;
    let at = long.len() - pad - 3;
    long[at..at + 3].copy_from_slice(&[(pad & 0x7f) as u8 | 0x80, (pad >> 7 & 0x7f) as u8 | 0x80, (pad >> 14) as u8]);
    add("guest_of_a_mebibyte", artifact(vec![]).0, b"", long, G, 1, 0);
    let slow_start = guest("(func $s (local $i i32) (loop $l (br_if $l (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (i32.const 5000)))) (i32.store (i32.const 0) (i32.const 3))) (start $s)",
        &packed("(i32.const 0)", "(i32.load (i32.const 0))"));
    add("guest_start", check(&calls(G)), b"", slow_start, G, 1, 0);
    add("guest_start_out_of_fuel", artifact(vec![]).0, b"", guest("(func $s (loop $l (br $l))) (start $s)", "(i64.const 0)"), 100_000, 2, 2);
    add("guest_load_out_of_fuel", artifact(vec![]).0, b"", echo.clone(), 500, 2, 2);
    add("guest_load_memory_out_of_fuel", artifact(vec![]).0, b"", echo.clone(), 2_000, 2, 2);
    let twice = |body: &str| {
        check(&format!("(local.set $i (call $guest_load (i32.const 0) (i32.const 0) (call $artifact_len)))
          (local.set $a (call $guest_call (local.get $i) (i32.const 0) (i32.const 5) (i32.const 4096) (i32.const 256) (i64.const 20000)))
          (local.set $b (call $guest_call (local.get $i) (i32.const 0) (i32.const 5) (i32.const 4096) (i32.const 256) (i64.const 20000))) {body}"))
    };
    let score_second = "(call $set_score (local.get $b)) (i32.const 1)";
    let counter = "(i32.store (i32.const 0) (i32.add (i32.load (i32.const 0)) (i32.const 1)))";
    add("guest_keeps_its_memory", twice(score_second), b"", guest("", &format!("{counter} {}", packed("(i32.const 0)", "(i32.load (i32.const 0))"))), G, 1, 0);
    add("guest_after_a_trap", twice(score_second), b"", guest("", &format!("{counter} (if (i32.eq (i32.load (i32.const 0)) (i32.const 1)) (then (unreachable))) (i64.const 9)")), G, 1, 0);
    add("guest_after_its_limit", twice(score_second), b"", guest("", &format!("{counter} (if (i32.eq (i32.load (i32.const 0)) (i32.const 1)) (then (loop $l (br $l)))) (i64.const 9)")), G, 1, 0);
    add("guest_same_units_each_call", check("(local.set $i (call $guest_load (i32.const 0) (i32.const 0) (call $artifact_len)))
        (local.set $a (call $fuel_used)) (drop (call $guest_call (local.get $i) (i32.const 0) (i32.const 5) (i32.const 4096) (i32.const 256) (i64.const -1)))
        (local.set $b (call $fuel_used)) (call $set_score (i64.sub (local.get $b) (local.get $a))) (i32.const 1)"), b"", echo.clone(), G, 1, 0);
    for (name, run) in [
        ("guest_result_at_cap", packed("(i32.const 0)", "(i32.const 256)")),
        ("guest_result_too_long", packed("(i32.const 0)", "(i32.const 257)")),
        ("guest_result_out_of_bounds", packed("(i32.const 65535)", "(i32.const 2)")),
        ("guest_result_empty", "(i64.const 0)".into()),
        ("guest_grows_to_cap", format!("(loop $l (br_if $l (i32.ne (memory.grow (i32.const 1)) (i32.const -1)))) {}", packed("(i32.const 0)", "(i32.sub (memory.size) (i32.const 56))"))),
        ("guest_divides_by_zero", "(i64.div_u (i64.const 1) (i64.extend_i32_u (i32.sub (local.get $n) (i32.const 5))))".into()),
    ] {
        let status = if name.ends_with("too_long") || name.ends_with("bounds") || name.ends_with("zero") { (2, 1) } else { (1, 0) };
        add(name, check(&calls(G)), b"", guest("", &run), G, status.0, status.1);
    }
    let deep = |n: u32| guest("(func $down (param i32) (result i32) (if (result i32) (i32.eqz (local.get 0)) (then (i32.const 0)) (else (i32.add (i32.const 1) (call $down (i32.sub (local.get 0) (i32.const 1)))))))",
        &format!("(drop (call $down (i32.const {n}))) (i64.const 1)"));
    add("guest_recurse_998", check(&calls(G)), b"", deep(998), G, 1, 0);
    add("guest_recurse_999", check(&calls(G)), b"", deep(999), G, 2, 1);
    let alloc_out = wat(r#"(module (memory (export "memory") 1) (func (export "alloc") (param i32) (result i32) (i32.const 65532)) (func (export "run") (param i32 i32) (result i64) (i64.const 0)))"#);
    add("guest_alloc_out_of_bounds", check(&calls(G)), b"", alloc_out, G, 2, 1);
    let call = |handle: &str, ptr: &str, out: &str| check(&format!("(drop (call $guest_load (i32.const 0) (i32.const 0) (call $artifact_len))) (drop (call $guest_call (i32.const {handle}) (i32.const {ptr}) (i32.const 5) (i32.const {out}) (i32.const 256) (i64.const 1000))) (i32.const 1)"));
    add("guest_call_unknown_handle", call("1", "0", "0"), b"", echo.clone(), G, 2, 4);
    add("guest_call_negative_handle", call("-1", "0", "0"), b"", echo.clone(), G, 2, 4);
    add("guest_call_input_out_of_range", call("0", "65532", "0"), b"", echo.clone(), G, 2, 4);
    add("guest_call_output_out_of_range", call("0", "0", "65281"), b"", echo.clone(), G, 2, 4);
    add("guest_call_no_limit_left", check(&calls(0)), b"", echo.clone(), G, 2, 1);
    add("guest_call_misuse_after_output", with(text, "(call $output (i32.const 0) (i32.const 5)) (drop (call $guest_call (i32.const 0) (i32.const 0) (i32.const 0) (i32.const 0) (i32.const 0) (i64.const 0))) (i32.const 1)"), b"", vec![], G, 2, 4);

    // What the design states about scores and outputs.
    let seed = SEED.to_vec();
    let minus = |n: i64| Some(n as u64);
    for (name, score, output) in [
        ("grow_to_cap", None, Some(1024u32.to_le_bytes().to_vec())),
        ("guest_ok", Some(5), None),
        ("guest_sub_fuel_out", minus(-3), None),
        ("guest_trap", minus(-2), None),
        ("guest_with_imports", m1, None),
        ("guest_not_wasm", m1, None),
        ("params", None, Some(b"bcd\0".to_vec())),
        ("artifact", None, Some(b"work".to_vec())),
        ("seed", None, Some(seed)),
        ("output_last_wins", None, Some(b"second".to_vec())),
        ("output_and_score_on_fail", m1, Some(b"first".to_vec())),
        ("dropped_on_trap", Some(0), Some(vec![])),
        ("dropped_on_bad_return", Some(0), Some(vec![])),
        ("guest_from_params", Some(0), None),
        ("guest_from_memory", Some(0), None),
        ("guest_fourth", Some(3), None),
        ("guest_fifth", m1, None),
        ("guest_without_run", m1, None),
        ("guest_run_of_another_type", m1, None),
        ("guest_float", m1, None),
        ("guest_memory_over_cap", m1, None),
        ("guest_table_over_cap", m1, None),
        ("guest_start_traps", m1, None),
        ("guest_data_out_of_bounds", m1, None),
        ("guest_empty", m1, None),
        ("guest_over_a_mebibyte", m1, None),
        ("guest_of_a_mebibyte", Some(0), None),
        ("guest_start", Some(3), None),
        ("guest_keeps_its_memory", Some(2), None),
        ("guest_after_a_trap", Some(9), None),
        ("guest_after_its_limit", Some(9), None),
        ("guest_result_at_cap", Some(256), None),
        ("guest_result_too_long", minus(-4), None),
        ("guest_result_out_of_bounds", minus(-2), None),
        ("guest_result_empty", Some(0), None),
        ("guest_grows_to_cap", Some(200), None),
        ("guest_divides_by_zero", minus(-2), None),
        ("guest_recurse_999", minus(-2), None),
        ("guest_alloc_out_of_bounds", minus(-2), None),
        ("guest_call_no_limit_left", minus(-3), None),
    ] {
        let case = list.iter_mut().find(|c| c.name == name).expect(name);
        case.score = score;
        case.output = output;
    }
    list
}

const SEED: [u8; 32] = *b"the seed of the conformance runs";

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn main() {
    let list = cases();
    let mut json = String::from("[\n");
    let mut units = Vec::new();
    for (i, c) in list.iter().enumerate() {
        let run = |slice: u64| {
            let mut run = Run::new(&c.check, &c.params, &c.artifact, SEED, c.fuel);
            while !run.step(slice) {}
            let v = run.verdict().expect("a finished run has a verdict");
            (v.status, v.reason, v.score, v.units, v.output.clone(), v.digest)
        };
        let whole = run(u64::MAX);
        assert_eq!((whole.0, whole.1), (c.status, c.reason), "{}: status and reason", c.name);
        if let Some(score) = c.score {
            assert_eq!(whole.2, score, "{}: score", c.name);
        }
        if let Some(output) = &c.output {
            assert_eq!(&whole.4, output, "{}: output", c.name);
        }
        if c.reason == 2 {
            assert_eq!(whole.3, c.fuel, "{}: units are the limit", c.name);
        }
        if c.reason == 10 {
            assert_eq!(whole.3, 0, "{}: no units", c.name);
        }
        for slice in [1, 2, 3, 7, 64, 1000, 12_345, 1_000_000] {
            if whole.3 / slice < 2_000_000 {
                assert_eq!(run(slice), whole, "{}: slices of {slice}", c.name);
            }
        }
        units.push((c.name.clone(), whole.3));
        write!(
            json,
            r#"  {{"name":"{}","check":"{}","params":"{}","artifact":"{}","seed":"{}","fuel":"{}","status":{},"reason":{},"score":"{}","units":"{}","output":"{}","digest":"{}"}}{}"#,
            c.name, blob(&c.check), blob(&c.params), blob(&c.artifact), hex(&SEED), c.fuel, whole.0, whole.1, whole.2, whole.3,
            hex(&whole.4), hex(&whole.5), if i + 1 < list.len() { ",\n" } else { "\n]\n" }
        )
        .expect("a string takes everything");
        println!("{:<34} {} {:>2} {:>12}", c.name, whole.0, whole.1, whole.3);
    }
    let of = |name: &str| units.iter().find(|u| u.0 == name).expect("a case").1;
    let deep: Vec<u64> = [999, 1000, 1001, 5000, 100_000].iter().map(|d| of(&format!("recurse_{d}"))).collect();
    assert!(deep.iter().all(|u| *u == deep[0]), "too deep a recursion always uses the same units");
    std::fs::write("cases/cases.json", json).expect("cases/cases.json");
    println!("{} cases", list.len());
}

/// Hex; a run of more than 64 equal bytes is written as `*count,byte;` so that padded modules stay small.
fn blob(bytes: &[u8]) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < bytes.len() {
        let same = bytes[at..].iter().take_while(|b| **b == bytes[at]).count();
        if same > 64 {
            write!(out, "*{same},{:02x};", bytes[at]).expect("a string takes everything");
            at += same;
        } else {
            write!(out, "{:02x}", bytes[at]).expect("a string takes everything");
            at += 1;
        }
    }
    out
}
