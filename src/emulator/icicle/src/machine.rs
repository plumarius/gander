//! One program that a client controls, which can go back.
use std::{
    collections::HashSet,
    ops::Range,
    path::Path,
    sync::{Arc, atomic::{AtomicBool, Ordering}},
    time::Duration,
};

use icicle_vm::cpu::{Config, mem::{Mapping, perm}};

use crate::{
    files::Files,
    fuzz::{Fuzzer, Setup},
    heap::{Block, Heap},
    history::{Change, History},
    memory::{self, PAGE},
    path_calls,
    program::Program,
    registers,
    stop::{Reason, Stop},
    world::{Call, Hook},
    x86,
};

/// After going back so far, the next steps back start from a new snapshot this many steps before.
const NEAR: u64 = 1000;

pub struct Permissions {
    pub read: bool,
    pub write: bool,
    pub execute: bool,
}

pub struct Machine {
    program: Program,
    breakpoints: HashSet<u64>,
    history: History,
    /// The function of the user can run now, and the client can go back.
    has_begun: bool,
    pub last_stop: Stop,
    pub fuzzer: Option<Fuzzer>,
}

impl Machine {
    /// `processors`: the folder with the descriptions of Ghidra.
    pub fn new(processors: &Path) -> Self {
        let mut vm = icicle_vm::build_with_path(&Config::from_target_triple("x86_64-none"), processors).expect("the descriptions of the processors");
        x86::add_to(&mut vm);
        Self { program: Program::new(vm), breakpoints: HashSet::new(), history: History::default(), has_begun: false, last_stop: Stop { reason: Reason::Step, steps: 0 }, fuzzer: None }
    }

    /// Stops the program when something sets it.
    pub fn interrupt(&self) -> Arc<AtomicBool> {
        self.program.vm.interrupt_flag.clone()
    }

    /// Adds memory with zeros. The program can use exactly these bytes, and nothing else can be in the same pages. false: there is something already.
    pub fn map(&mut self, at: u64, size: u64, permissions: Permissions) -> bool {
        let mut bits = perm::MAP | perm::INIT;
        for (has, bit) in [(permissions.read, perm::READ), (permissions.write, perm::WRITE), (permissions.execute, perm::EXEC)] {
            bits |= if has { bit } else { 0 };
        }
        self.change(Change::Map { at, size, permissions: bits })
    }

    /// Writes also where the program cannot. false: there is no memory, or it is code that can already be translated for a moment that the client can go back to.
    pub fn write(&mut self, at: u64, bytes: &[u8]) -> bool {
        if !self.history.is_empty() && self.program.vm.cpu.mem.get_perm(at) & perm::EXEC != 0 {
            if self.has_begun {
                return false;
            }
            self.program.forget_translated();
        }
        self.change(Change::Write { at, bytes: bytes.into() })
    }

    pub fn set_register(&mut self, number: usize, value: &[u8]) -> bool {
        self.change(Change::Register { number, value: value.into() })
    }

    pub fn read(&mut self, at: u64, size: u64) -> Option<Vec<u8>> {
        let mut bytes = vec![0; usize::try_from(size).ok()?];
        self.program.vm.cpu.mem.read_bytes(at, &mut bytes, perm::NONE).ok()?;
        Some(bytes)
    }

    pub fn registers(&mut self) -> Vec<Vec<u8>> {
        registers::read_all(&mut self.program.vm.cpu)
    }

    pub fn set_breakpoint(&mut self, at: u64, is_on: bool) {
        if is_on { self.breakpoints.insert(at) } else { self.breakpoints.remove(&at) };
        self.place_breakpoint(at, is_on);
    }

    /// Those of the hooks have to stay.
    fn place_breakpoint(&mut self, at: u64, is_on: bool) {
        let program = &mut self.program;
        if is_on { program.vm.add_breakpoint(at) } else { !program.rules.hooks.contains_key(&at) && program.vm.remove_breakpoint(at) };
    }

    // These are only for before the program runs, so they are not in the history.

    pub fn add_hook(&mut self, at: u64, hook: Hook, is_inside: bool) -> bool {
        self.program.add_hook(at, hook, is_inside)
    }

    pub fn set_result(&mut self, system_call: u64, result: u64) {
        self.program.rules.results.insert(system_call, result);
        if path_calls::opens(system_call) {
            self.program.world.files.keep_for_user(result);
        }
    }

    pub fn set_linux_from(&mut self, at: u64) {
        self.program.rules.linux_from = at;
        self.program.world.files.use_windows_paths();
    }

    pub fn set_input(&mut self, input: Vec<u8>) {
        self.program.rules.input = Some(input.into());
    }

    pub fn give_file(&mut self, path: &[u8], bytes: Vec<u8>) {
        self.program.world.files.give(path, bytes);
    }

    pub fn set_thread_start(&mut self, at: u64) {
        self.program.world.thread_start = at;
    }

    /// Where `malloc` gives memory. false: there is something already.
    pub fn start_heap(&mut self, at: u64) -> bool {
        Heap::start(&mut self.program.vm.cpu, at).map(|heap| self.program.world.heap = heap).is_some()
    }

    /// The program is now at its start: nobody can go back to what it did before.
    pub fn begin(&mut self) {
        self.history = History::default();
        self.program.rules.steps_before += self.program.vm.cpu.icount();
        self.program.vm.cpu.icount = 0;
        self.has_begun = true;
        self.last_stop = Stop { reason: Reason::Step, steps: 0 };
    }

    /// The program is only for a fuzzer after this. false: there is something where the input goes.
    pub fn start_fuzzer(&mut self, setup: Setup) -> bool {
        self.fuzzer = Fuzzer::new(&mut self.program, setup);
        self.fuzzer.is_some()
    }

    pub fn fuzz(&mut self, time: Duration) -> Option<&Fuzzer> {
        let fuzzer = self.fuzzer.as_mut()?;
        fuzzer.run(&mut self.program, time);
        Some(fuzzer)
    }

    /// The code that some input ran.
    pub fn reached(&self) -> Option<Vec<Range<u64>>> {
        Some(self.fuzzer.as_ref()?.reached(&self.program))
    }

    pub fn heap_end(&self) -> u64 {
        self.program.world.heap.end()
    }

    /// The block of `malloc` that has an address, or the nearest one.
    pub fn block_at(&self, at: u64) -> Option<Block> {
        self.program.world.heap.nearest(at)
    }

    /// What the program wrote for the user to read.
    pub fn output(&self) -> &[u8] {
        &self.program.world.output
    }

    pub fn files(&self) -> &Files {
        &self.program.world.files
    }

    /// The path of the system call that stopped the program, when only the user knows if there is such a file.
    pub fn unknown_path(&mut self) -> Option<Vec<u8>> {
        if self.last_stop.reason == Reason::SystemCall { self.program.unknown_path() } else { None }
    }

    /// The last call to a function that runs in the place of another one, and that did not return yet.
    pub fn last_call(&self, stack: u64) -> Option<&Call> {
        self.program.world.calls.iter().rfind(|call| call.stack >= stack).map(|call| &**call)
    }

    pub fn run(&mut self) -> &Stop {
        self.prepare();
        let reason = self.program.run(u64::MAX, &self.breakpoints);
        self.stopped(reason)
    }

    /// Runs one instruction. What a hook does is a part of the call to it.
    pub fn step(&mut self) -> &Stop {
        self.prepare();
        let steps = self.program.vm.cpu.icount() + if self.program.is_at_hook() { 0 } else { 1 };
        let reason = self.program.run(steps, &self.breakpoints);
        self.stopped(reason)
    }

    /// Goes back one instruction. At the start nothing changes.
    pub fn step_back(&mut self) -> &Stop {
        self.back_to(self.program.vm.cpu.icount().saturating_sub(1))
    }

    /// Goes back to where the program was after so many steps.
    pub fn back_to(&mut self, steps: u64) -> &Stop {
        let reason = self.go_back_to(steps.min(self.program.vm.cpu.icount()));
        self.stopped(reason)
    }

    fn prepare(&mut self) {
        let steps = self.program.vm.cpu.icount();
        self.history.forget_after(steps);
        if self.history.needs_snapshot(steps) {
            self.history.add_snapshot(steps, self.program.snapshot());
        }
    }

    fn stopped(&mut self, reason: Reason) -> &Stop {
        // Icicle stops in the middle of the instruction that cannot run. A processor goes back to its start.
        if self.program.vm.is_mid_instruction() {
            self.go_back_to(self.program.vm.cpu.icount() - 1);
        }
        self.last_stop = Stop { reason, steps: self.program.vm.cpu.icount() };
        &self.last_stop
    }

    /// Runs the program again from a snapshot, with the changes of the client.
    fn go_back_to(&mut self, steps: u64) -> Reason {
        let Some((state, changes)) = self.history.way_to(steps) else { return Reason::Step };
        self.program.restore(&state);
        // Icicle is slower with them, and what already ran once does not stop there now.
        let breakpoints: Vec<_> = self.breakpoints.iter().copied().collect();
        for at in &breakpoints {
            self.place_breakpoint(*at, false);
        }
        for (at, change) in changes {
            self.run_to(at);
            self.apply(&change);
        }
        if steps - self.program.vm.cpu.icount() > 2 * NEAR {
            self.run_to(steps - NEAR);
            self.history.add_snapshot(steps - NEAR, self.program.snapshot());
        }
        let reason = self.run_to(steps);
        for at in breakpoints {
            self.place_breakpoint(at, true);
        }
        reason
    }

    /// Runs what already ran once.
    fn run_to(&mut self, steps: u64) -> Reason {
        loop {
            match self.program.run(steps, &HashSet::new()) {
                // It is for what the client sees, and stopping here would leave a wrong state.
                Reason::Interrupted => self.program.vm.interrupt_flag.store(false, Ordering::Relaxed),
                reason => return reason,
            }
        }
    }

    fn change(&mut self, change: Change) -> bool {
        let steps = self.program.vm.cpu.icount();
        let is_possible = self.apply(&change);
        // Before the program runs, the first snapshot has everything.
        if is_possible && !self.history.is_empty() {
            self.history.forget_after(steps);
            self.history.add_change(steps, change);
        }
        is_possible
    }

    fn apply(&mut self, change: &Change) -> bool {
        let cpu = &mut self.program.vm.cpu;
        match change {
            Change::Map { at, size, permissions } => {
                let start = at & !(PAGE - 1);
                let Some(end) = at.checked_add(*size).and_then(|end| end.checked_next_multiple_of(PAGE)) else { return false };
                let is_new = cpu.mem.map_memory_len(start, end - start, Mapping { perm: perm::MAP | perm::INIT, value: 0 });
                if is_new {
                    memory::allow(cpu, *at, *size, *permissions);
                    self.program.world.areas.add(*at, *size, *permissions);
                }
                is_new
            }
            Change::Write { at, bytes } => {
                memory::unshare(cpu, *at, bytes.len() as u64);
                cpu.mem.write_bytes(*at, bytes, perm::NONE).is_ok()
            }
            Change::Register { number, value } => registers::write(cpu, *number, value),
        }
    }
}
