//! One run of a check: the rules, the host functions and the driver.
//!
//! The driver never nests one call inside another. A host function that has to run a guest stops the check, the driver
//! runs the guest as a call of its own and then resumes the check with the answer. So every piece of a run can be
//! paused, and a run cut into slices goes through exactly the same steps as a run in one go.

use crate::{
    hash::{self, Hash},
    scan::{self, Facts},
};
use core::{fmt, ops::Range};
use wasmi::{
    Caller, CompilationMode, Config, EnforcedLimits, Engine, Error, Extern, Func, FuncType, Instance, Linker, Memory, Module,
    ResourceLimiter, ResumableCall, ResumableCallHostTrap, ResumableCallOutOfFuel, Store, TrapCode, Val, ValType,
    errors::{ErrorKind, HostError, InstantiationError, LimiterError, MemoryError, TableError},
};

pub const PASS: u8 = 1;
pub const FAIL: u8 = 2;

pub const OK: u16 = 0;
pub const CHECK_FAILED: u16 = 1;
pub const OUT_OF_FUEL: u16 = 2;
pub const TRAP: u16 = 3;
pub const BAD_ABI: u16 = 4;
pub const CHECK_REJECTED: u16 = 10;

const CHECK_MEMORY: u64 = 64 << 20;
const GUEST_MEMORY: u64 = 16 << 20;
const TABLE_ELEMENTS: u64 = 65_536;
const CALL_DEPTH: usize = 1_000;
const STACK_BYTES: usize = 1_000_000;
const MAX_LOCALS: u64 = 1_000_000;
const MAX_GUESTS: usize = 4;
const MAX_GUEST_LEN: usize = 1 << 20;
const MAX_OUTPUT: u32 = 4_096;
/// Units per byte of a module that `guest_load` compiles, and for every load. Compiling takes the host about as long as
/// running that many units.
const LOAD_UNITS: u64 = 8;
const LOAD_BASE_UNITS: u64 = 1_000;

const GUEST_TRAPPED: i64 = -2;
const GUEST_LIMIT: i64 = -3;
const GUEST_TOO_LONG: i64 = -4;

pub struct Verdict {
    pub status: u8,
    pub reason: u16,
    pub score: u64,
    pub units: u64,
    pub output: Vec<u8>,
    pub digest: Hash,
}

/// Units for copying `len` bytes across the boundary.
fn copy_units(len: u64) -> u64 {
    len.div_ceil(64)
}

fn engine() -> Engine {
    let mut c = Config::default();
    c.consume_fuel(true)
        .compilation_mode(CompilationMode::Eager)
        .ignore_custom_sections(true)
        .enforced_limits(EnforcedLimits::strict())
        .floats(false)
        .wasm_mutable_global(true)
        .wasm_sign_extension(true)
        .wasm_multi_value(true)
        .wasm_bulk_memory(true)
        .wasm_reference_types(true)
        .wasm_saturating_float_to_int(false)
        .wasm_multi_memory(false)
        .wasm_tail_call(false)
        .wasm_extended_const(false)
        .wasm_custom_page_sizes(false)
        .wasm_wide_arithmetic(false);
    c.set_max_stack_height(STACK_BYTES).set_max_recursion_depth(CALL_DEPTH);
    Engine::new(&c)
}

/// Refuses growth past the caps. A host that has no memory left must not turn into a verdict, so that ends the engine.
struct Caps(u64);

impl ResourceLimiter for Caps {
    fn memory_growing(&mut self, _: usize, desired: usize, _: Option<usize>) -> Result<bool, LimiterError> {
        Ok(desired as u64 <= self.0)
    }
    fn table_growing(&mut self, _: usize, desired: usize, _: Option<usize>) -> Result<bool, LimiterError> {
        Ok(desired as u64 <= TABLE_ELEMENTS)
    }
    fn memory_grow_failed(&mut self, error: &MemoryError) -> Result<(), LimiterError> {
        match error {
            MemoryError::OutOfSystemMemory => panic!("the host is out of memory"),
            _ => Ok(()),
        }
    }
    fn table_grow_failed(&mut self, error: &TableError) -> Result<(), LimiterError> {
        match error {
            TableError::OutOfSystemMemory => panic!("the host is out of memory"),
            _ => Ok(()),
        }
    }
    fn instances(&self) -> usize {
        1
    }
    fn tables(&self) -> usize {
        100
    }
    fn memories(&self) -> usize {
        1
    }
}

/// What the check's store holds.
struct Host {
    caps: Caps,
    params: Vec<u8>,
    artifact: Vec<u8>,
    seed: Hash,
    memory: Option<Memory>,
    output: Vec<u8>,
    score: u64,
    limit: u64,
    /// Units the run still has that are not in the store's own meter, because the current slice is smaller.
    outside: u64,
    /// Why a host function stopped the check. Nothing here means it was misused.
    stop: Option<Stop>,
}

enum Stop {
    OutOfFuel,
    Load { source: Source, from: Range<usize> },
    Call(Request),
}

enum Source {
    Artifact,
    Params,
    Memory,
}

/// A guest call. The input stays in the check's memory until its copy is paid for.
struct Request {
    guest: usize,
    input: Range<usize>,
    out_ptr: usize,
    out_cap: u32,
    limit: u64,
}

/// The error that hands control from a host function back to the driver.
#[derive(Debug)]
struct Stopped;

impl fmt::Display for Stopped {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("stopped")
    }
}

impl HostError for Stopped {}

type Ctx<'a> = Caller<'a, Host>;

fn misuse<T>() -> Result<T, Error> {
    Err(Error::host(Stopped))
}

fn stop<T>(c: &mut Ctx, reason: Stop) -> Result<T, Error> {
    c.data_mut().stop = Some(reason);
    Err(Error::host(Stopped))
}

fn charge(c: &mut Ctx, units: u64) -> Result<(), Error> {
    let own = c.get_fuel()?;
    if units <= own {
        return c.set_fuel(own - units);
    }
    let missing = units - own;
    if missing > c.data().outside {
        return stop(c, Stop::OutOfFuel);
    }
    c.data_mut().outside -= missing;
    c.set_fuel(0)
}

/// The byte range `ptr..ptr+len` when it lies inside `size`.
fn range(ptr: i32, len: i32, size: usize) -> Result<Range<usize>, Error> {
    let (ptr, len) = (ptr as u32 as usize, len as u32 as usize);
    match ptr.checked_add(len) {
        Some(end) if end <= size => Ok(ptr..end),
        _ => misuse(),
    }
}

/// The check's memory and the host's data, side by side.
fn parts<'a>(c: &'a mut Ctx) -> (&'a mut [u8], &'a mut Host) {
    let memory = c.data().memory.expect("the check's memory is set before anything runs");
    memory.data_and_store_mut(c)
}

fn copy_in(c: &mut Ctx, artifact: bool, dst: i32, off: i32, len: i32) -> Result<(), Error> {
    let (memory, host) = parts(c);
    let from = if artifact { &host.artifact } else { &host.params };
    let (to, from) = (range(dst, len, memory.len())?, range(off, len, from.len())?);
    charge(c, copy_units(to.len() as u64))?;
    let (memory, host) = parts(c);
    let source = if artifact { &host.artifact } else { &host.params };
    memory[to].copy_from_slice(&source[from]);
    Ok(())
}

fn linker(engine: &Engine) -> Linker<Host> {
    let mut l = Linker::new(engine);
    fn define(l: &mut Linker<Host>) -> Result<(), wasmi::errors::LinkerError> {
        l.func_wrap("host", "params_len", |c: Ctx| c.data().params.len() as i32)?;
        l.func_wrap("host", "params_read", |mut c: Ctx, dst: i32, off: i32, len: i32| copy_in(&mut c, false, dst, off, len))?;
        l.func_wrap("host", "artifact_len", |c: Ctx| c.data().artifact.len() as i32)?;
        l.func_wrap("host", "artifact_read", |mut c: Ctx, dst: i32, off: i32, len: i32| copy_in(&mut c, true, dst, off, len))?;
        l.func_wrap("host", "seed", |mut c: Ctx, dst: i32| -> Result<(), Error> {
            let to = range(dst, 32, parts(&mut c).0.len())?;
            charge(&mut c, copy_units(32))?;
            let (memory, host) = parts(&mut c);
            memory[to].copy_from_slice(&host.seed);
            Ok(())
        })?;
        l.func_wrap("host", "output", |mut c: Ctx, ptr: i32, len: i32| -> Result<(), Error> {
            let from = range(ptr, len, parts(&mut c).0.len())?;
            if len as u32 > MAX_OUTPUT {
                return misuse();
            }
            charge(&mut c, copy_units(from.len() as u64))?;
            let (memory, host) = parts(&mut c);
            host.output = memory[from].to_vec();
            Ok(())
        })?;
        l.func_wrap("host", "set_score", |mut c: Ctx, score: i64| c.data_mut().score = score as u64)?;
        l.func_wrap("host", "fuel_used", |c: Ctx| -> Result<i64, Error> {
            Ok((c.data().limit - c.data().outside - c.get_fuel()?) as i64)
        })?;
        l.func_wrap("host", "guest_load", |mut c: Ctx, src: i32, off: i32, len: i32| -> Result<i32, Error> {
            let (memory, host) = parts(&mut c);
            let (source, size) = match src {
                0 => (Source::Artifact, host.artifact.len()),
                1 => (Source::Params, host.params.len()),
                2 => (Source::Memory, memory.len()),
                _ => return misuse(),
            };
            let from = range(off, len, size)?;
            stop(&mut c, Stop::Load { source, from })
        })?;
        l.func_wrap(
            "host",
            "guest_call",
            |mut c: Ctx, guest: i32, in_ptr: i32, in_len: i32, out_ptr: i32, out_cap: i32, limit: i64| -> Result<i64, Error> {
                let (memory, _) = parts(&mut c);
                let input = range(in_ptr, in_len, memory.len())?;
                let out = range(out_ptr, out_cap, memory.len())?;
                let guest = guest as u32 as usize;
                stop(&mut c, Stop::Call(Request { guest, input, out_ptr: out.start, out_cap: out_cap as u32, limit: limit as u64 }))
            },
        )?;
        Ok(())
    }
    define(&mut l).expect("the host functions have different names");
    l
}

/// A module under the rules, instantiated, its start function not run yet.
struct Loaded<T> {
    store: Store<T>,
    instance: Instance,
    memory: Memory,
    start: Option<Func>,
}

/// What a module asks for at load, or None when it is over the caps or unreadable.
fn facts(module: &[u8], memory: u64) -> Option<Facts> {
    scan::scan(module)
        .filter(|f| f.memory <= memory && f.locals <= MAX_LOCALS && f.tables.iter().all(|t| *t <= TABLE_ELEMENTS))
}

/// Compiles and instantiates. `exports` are the functions the module must have. The error is the reason code.
fn load<T: 'static>(
    module: &[u8],
    facts: Facts,
    data: T,
    caps: fn(&mut T) -> &mut Caps,
    linker: fn(&Engine) -> Linker<T>,
    exports: &[(&str, &[ValType], &[ValType])],
) -> Result<Loaded<T>, u16> {
    let engine = engine();
    let compiled = match &facts.start {
        // The module as it was handed in has to be valid; the rewritten one is what runs.
        Some(start) => Module::validate(&engine, module).and_then(|()| Module::new(&engine, &start.module)),
        None => Module::new(&engine, module),
    }
    .map_err(|e| {
        // The one translation error that depends on the host and not on the module.
        assert!(!e.to_string().contains("system memory"), "the host is out of memory");
        CHECK_REJECTED
    })?;
    let has = |name: &str, want: &FuncType| compiled.get_export(name).is_some_and(|e| e.func().is_some_and(|t| t == want));
    if !exports.iter().all(|(name, params, results)| {
        has(name, &FuncType::new(params.iter().copied(), results.iter().copied()))
    }) || !compiled.get_export("memory").is_some_and(|e| e.memory().is_some())
    {
        return Err(BAD_ABI);
    }
    let mut store = Store::new(&engine, data);
    store.limiter(move |data| caps(data));
    let instance = linker(&engine).instantiate_and_start(&mut store, &compiled).map_err(|e| match e.kind() {
        ErrorKind::Linker(_)
        | ErrorKind::Instantiation(
            InstantiationError::ImportTypeMismatch { .. } | InstantiationError::FuncTypeMismatch { .. },
        ) => BAD_ABI,
        ErrorKind::Instantiation(
            InstantiationError::FailedToInstantiateMemory(MemoryError::OutOfSystemMemory)
            | InstantiationError::FailedToInstantiateTable(TableError::OutOfSystemMemory),
        ) => panic!("the host is out of memory"),
        // A data or element segment that does not fit.
        _ => TRAP,
    })?;
    let memory = instance.get_export(&store, "memory").and_then(Extern::into_memory).ok_or(BAD_ABI)?;
    let start = match &facts.start {
        Some(start) => Some(instance.get_func(&store, &start.export).ok_or(BAD_ABI)?),
        None => None,
    };
    Ok(Loaded { store, instance, memory, start })
}

struct Guest {
    store: Store<Caps>,
    memory: Memory,
    alloc: Func,
    run: Func,
}

/// A call that is about to start or to go on.
enum Call {
    New(Func, Vec<Val>),
    Paused(ResumableCallOutOfFuel),
    Answer(ResumableCallHostTrap, Val),
}

impl Call {
    fn go<T>(self, store: &mut Store<T>, out: &mut [Val]) -> Result<ResumableCall, Error> {
        match self {
            Call::New(func, inputs) => func.call_resumable(store, &inputs, out),
            Call::Paused(call) => call.resume(store, out),
            Call::Answer(call, value) => call.resume(store, &[value], out),
        }
    }
}

/// What runs now.
enum Task {
    /// The check: its start function first when it has one.
    Check { call: Call, starting: bool },
    /// The start function of a guest that is being loaded.
    Start { call: Call, guest: Box<Guest>, back: ResumableCallHostTrap },
    /// `alloc`, then `run`, of a guest call. `left` is what the call's own limit still allows.
    Guest { call: Call, running: bool, left: u64, request: Request, back: ResumableCallHostTrap },
}

/// How a slice of a call ended.
enum Ended {
    Finished(Vec<Val>),
    Paused(ResumableCallOutOfFuel),
    Host(ResumableCallHostTrap),
    Trapped,
}

fn slice<T>(store: &mut Store<T>, call: Call, fuel: u64, results: usize) -> Ended {
    store.set_fuel(fuel).expect("metering is on");
    let mut out = vec![Val::I32(0); results];
    match call.go(store, &mut out) {
        Ok(ResumableCall::Finished) => Ended::Finished(out),
        Ok(ResumableCall::OutOfFuel(call)) => Ended::Paused(call),
        Ok(ResumableCall::HostTrap(call)) => Ended::Host(call),
        Err(e) if e.as_trap_code() == Some(TrapCode::OutOfSystemMemory) => panic!("the host is out of memory"),
        Err(_) => Ended::Trapped,
    }
}

pub struct Run {
    check_hash: Hash,
    input_hash: Hash,
    limit: u64,
    /// Units the run still has.
    rest: u64,
    /// The smallest slice that lets the paused call go on.
    need: u64,
    check: Option<Loaded<Host>>,
    guests: Vec<Guest>,
    task: Option<Task>,
    verdict: Option<Verdict>,
}

impl Run {
    pub fn new(check: &[u8], params: &[u8], artifact: &[u8], seed: Hash, limit: u64) -> Self {
        let input_hash = hash::input_hash(&hash::sha256(&[params]), &hash::sha256(&[artifact]), &seed);
        let mut run = Run {
            check_hash: hash::sha256(&[check]),
            input_hash,
            limit,
            rest: limit,
            need: 0,
            check: None,
            guests: Vec::new(),
            task: None,
            verdict: None,
        };
        let host = Host {
            caps: Caps(CHECK_MEMORY),
            params: params.to_vec(),
            artifact: artifact.to_vec(),
            seed,
            memory: None,
            output: Vec::new(),
            score: 0,
            limit,
            outside: 0,
            stop: None,
        };
        let loaded = facts(check, CHECK_MEMORY).ok_or(CHECK_REJECTED).and_then(|facts| {
            load(check, facts, host, |h| &mut h.caps, linker, &[("check", &[], &[ValType::I32])])
        });
        match loaded {
            Err(reason) => run.end(reason),
            Ok(mut check) => {
                check.store.data_mut().memory = Some(check.memory);
                run.task = Some(match check.start {
                    Some(start) => Task::Check { call: Call::New(start, Vec::new()), starting: true },
                    None => Run::main(&check),
                });
                run.check = Some(check);
            }
        }
        run
    }

    fn main(check: &Loaded<Host>) -> Task {
        let func = check.instance.get_func(&check.store, "check").expect("the export was checked at load");
        Task::Check { call: Call::New(func, Vec::new()), starting: false }
    }

    pub fn verdict(&self) -> Option<&Verdict> {
        self.verdict.as_ref()
    }

    /// Units used so far.
    pub fn used(&self) -> u64 {
        self.limit - self.rest
    }

    /// Sets the verdict. Score and output count only when the check itself said pass or fail.
    fn end(&mut self, reason: u16) {
        let kept = self.check.take().filter(|_| reason == OK || reason == CHECK_FAILED);
        let (score, output) = kept.map(|c| c.store.into_data()).map_or((0, Vec::new()), |h| (h.score, h.output));
        if reason == OUT_OF_FUEL {
            self.rest = 0;
        }
        let status = if reason == OK { PASS } else { FAIL };
        let units = self.used();
        let output_hash = hash::sha256(&[&output]);
        let digest = hash::digest(&self.check_hash, &self.input_hash, status, reason, score, units, &output_hash);
        self.verdict = Some(Verdict { status, reason, score, units, output, digest });
        self.guests = Vec::new();
        self.task = None;
    }

    /// Runs on for about `max_units` units: more only when a single step needs more. True when the run is over.
    pub fn step(&mut self, max_units: u64) -> bool {
        let mut budget = max_units.max(self.need).max(1);
        self.need = 0;
        while let Some(task) = self.task.take() {
            let before = self.rest;
            self.advance(task, budget);
            budget = budget.saturating_sub(before - self.rest);
            if self.need > 0 {
                return false;
            }
        }
        true
    }

    /// Takes units for work the host does. False when the run does not have them.
    fn pay(&mut self, units: u64) -> bool {
        let enough = units <= self.rest;
        if enough {
            self.rest -= units;
        }
        enough
    }

    fn answer(&mut self, back: ResumableCallHostTrap, value: Val) {
        let starting = self.check.as_ref().is_some_and(|c| c.start.is_some());
        self.task = Some(Task::Check { call: Call::Answer(back, value), starting });
    }

    fn advance(&mut self, task: Task, budget: u64) {
        match task {
            Task::Check { call, starting } => self.advance_check(call, starting, budget),
            Task::Start { call, guest, back } => self.advance_start(call, guest, back, budget),
            Task::Guest { call, running, left, request, back } => self.advance_guest(call, running, left, request, back, budget),
        }
    }

    fn advance_check(&mut self, call: Call, starting: bool, budget: u64) {
        let check = self.check.as_mut().expect("the check lives as long as the run");
        let fuel = budget.min(self.rest);
        check.store.data_mut().outside = self.rest - fuel;
        let ended = slice(&mut check.store, call, fuel, usize::from(!starting));
        self.rest = check.store.get_fuel().expect("metering is on") + check.store.data().outside;
        match ended {
            Ended::Trapped => self.end(TRAP),
            Ended::Paused(call) if call.required_fuel() > self.rest => self.end(OUT_OF_FUEL),
            Ended::Paused(call) => {
                self.need = call.required_fuel();
                self.task = Some(Task::Check { call: Call::Paused(call), starting });
            }
            Ended::Finished(_) if starting => {
                check.start = None;
                self.task = Some(Run::main(check));
            }
            Ended::Finished(out) => match out[..] {
                [Val::I32(1)] => self.end(OK),
                [Val::I32(0)] => self.end(CHECK_FAILED),
                _ => self.end(BAD_ABI),
            },
            Ended::Host(back) => match check.store.data_mut().stop.take() {
                None => self.end(BAD_ABI),
                Some(Stop::OutOfFuel) => self.end(OUT_OF_FUEL),
                Some(Stop::Load { source, from }) => self.load_guest(source, from, back),
                Some(Stop::Call(request)) => self.call_guest(request, back),
            },
        }
    }

    fn load_guest(&mut self, source: Source, from: Range<usize>, back: ResumableCallHostTrap) {
        let refused = Val::I32(-1);
        if self.guests.len() == MAX_GUESTS || from.len() > MAX_GUEST_LEN {
            return self.answer(back, refused);
        }
        let len = from.len() as u64;
        if !self.pay(copy_units(len) + len * LOAD_UNITS + LOAD_BASE_UNITS) {
            return self.end(OUT_OF_FUEL);
        }
        let check = self.check.as_ref().expect("the check lives as long as the run");
        let module = match source {
            Source::Artifact => &check.store.data().artifact[from],
            Source::Params => &check.store.data().params[from],
            Source::Memory => &check.memory.data(&check.store)[from],
        };
        let Some(facts) = facts(module, GUEST_MEMORY) else {
            return self.answer(back, refused);
        };
        let room = copy_units(facts.memory) + facts.tables.iter().map(|t| copy_units(t * 4)).sum::<u64>();
        if room > self.rest {
            return self.end(OUT_OF_FUEL);
        }
        self.rest -= room;
        use ValType::{I32, I64};
        let loaded = load(module, facts, Caps(GUEST_MEMORY), |c| c, Linker::new, &[
            ("alloc", &[I32], &[I32]),
            ("run", &[I32, I32], &[I64]),
        ]);
        let Ok(loaded) = loaded else {
            return self.answer(back, refused);
        };
        let func = |name| loaded.instance.get_func(&loaded.store, name).expect("the export was checked at load");
        let guest = Guest { alloc: func("alloc"), run: func("run"), memory: loaded.memory, store: loaded.store };
        match loaded.start {
            Some(start) => self.task = Some(Task::Start { call: Call::New(start, Vec::new()), guest: Box::new(guest), back }),
            None => self.add_guest(guest, back),
        }
    }

    fn add_guest(&mut self, guest: Guest, back: ResumableCallHostTrap) {
        self.guests.push(guest);
        self.answer(back, Val::I32(self.guests.len() as i32 - 1));
    }

    fn advance_start(&mut self, call: Call, mut guest: Box<Guest>, back: ResumableCallHostTrap, budget: u64) {
        let fuel = budget.min(self.rest);
        let ended = slice(&mut guest.store, call, fuel, 0);
        self.rest -= fuel - guest.store.get_fuel().expect("metering is on");
        match ended {
            Ended::Finished(_) => self.add_guest(*guest, back),
            Ended::Paused(call) if call.required_fuel() > self.rest => self.end(OUT_OF_FUEL),
            Ended::Paused(call) => {
                self.need = call.required_fuel();
                self.task = Some(Task::Start { call: Call::Paused(call), guest, back });
            }
            Ended::Trapped | Ended::Host(_) => self.answer(back, Val::I32(-1)),
        }
    }

    fn call_guest(&mut self, request: Request, back: ResumableCallHostTrap) {
        let Some(guest) = self.guests.get(request.guest) else {
            return self.end(BAD_ABI);
        };
        let call = Call::New(guest.alloc, vec![Val::I32(request.input.len() as i32)]);
        self.task = Some(Task::Guest { call, running: false, left: request.limit, request, back });
    }

    /// Takes units for a copy inside a guest call. None when the call is over: the task or the verdict is set then.
    fn pay_in_call(&mut self, units: u64, left: &mut u64, back: ResumableCallHostTrap) -> Option<ResumableCallHostTrap> {
        if units > self.rest {
            self.end(OUT_OF_FUEL);
            None
        } else if units > *left {
            self.answer(back, Val::I64(GUEST_LIMIT));
            None
        } else {
            self.rest -= units;
            *left -= units;
            Some(back)
        }
    }

    fn advance_guest(&mut self, call: Call, running: bool, mut left: u64, request: Request, back: ResumableCallHostTrap, budget: u64) {
        let guest = &mut self.guests[request.guest];
        let fuel = budget.min(self.rest).min(left);
        let ended = slice(&mut guest.store, call, fuel, 1);
        let used = fuel - guest.store.get_fuel().expect("metering is on");
        self.rest -= used;
        left -= used;
        let out = match ended {
            Ended::Finished(out) => out,
            Ended::Trapped | Ended::Host(_) => return self.answer(back, Val::I64(GUEST_TRAPPED)),
            Ended::Paused(call) if call.required_fuel() > self.rest => return self.end(OUT_OF_FUEL),
            Ended::Paused(call) if call.required_fuel() > left => return self.answer(back, Val::I64(GUEST_LIMIT)),
            Ended::Paused(call) => {
                self.need = call.required_fuel();
                self.task = Some(Task::Guest { call: Call::Paused(call), running, left, request, back });
                return;
            }
        };
        match (running, &out[..]) {
            (false, [Val::I32(ptr)]) => {
                let ptr = *ptr as u32 as usize;
                let Some(back) = self.pay_in_call(copy_units(request.input.len() as u64), &mut left, back) else { return };
                let check = self.check.as_ref().expect("the check lives as long as the run");
                let guest = &mut self.guests[request.guest];
                if guest.memory.write(&mut guest.store, ptr, &check.memory.data(&check.store)[request.input.clone()]).is_err() {
                    return self.answer(back, Val::I64(GUEST_TRAPPED));
                }
                let call = Call::New(guest.run, vec![Val::I32(ptr as i32), Val::I32(request.input.len() as i32)]);
                self.task = Some(Task::Guest { call, running: true, left, request, back });
            }
            (true, [Val::I64(packed)]) => {
                let (ptr, len) = ((*packed as u64 >> 32) as usize, *packed as u32);
                if len > request.out_cap {
                    return self.answer(back, Val::I64(GUEST_TOO_LONG));
                }
                let Some(back) = self.pay_in_call(copy_units(u64::from(len)), &mut left, back) else { return };
                let mut result = vec![0; len as usize];
                let guest = &self.guests[request.guest];
                if guest.memory.read(&guest.store, ptr, &mut result).is_err() {
                    return self.answer(back, Val::I64(GUEST_TRAPPED));
                }
                let check = self.check.as_mut().expect("the check lives as long as the run");
                check.memory.write(&mut check.store, request.out_ptr, &result).expect("the range was checked at the call");
                self.answer(back, Val::I64(i64::from(len)));
            }
            _ => unreachable!("the types were checked at load"),
        }
    }
}
