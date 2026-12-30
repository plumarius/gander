//! A program and what is outside of it. `run` is the only way in which it goes on.
use std::{collections::HashSet, ops::Range};

use icicle_vm::{
    Snapshot, Vm, VmExit,
    cpu::{Cpu, ExceptionCode as Code, ValueSource, mem::{Mapping, perm}},
};
use pcode::VarNode;

use crate::{
    memory::{self, Fault, PAGE},
    path_calls,
    registers,
    stop::Reason,
    system,
    translated::Translated,
    world::{Answer, Call, Hook, Rules, World},
};

/// `ret`, which is at each address outside of the program that has a hook. It never runs, but with no instruction there Icicle would try to translate it each time.
const RETURN: [u8; 1] = [0xc3];
/// The instruction `syscall`.
const SYSTEM_CALL: [u8; 2] = [0x0f, 0x05];
/// The smallest load that can read more than what the code needs, as the ones of a fast `strlen` do.
const WORD: u64 = 8;
/// What such a load gets for the bytes that the program cannot use. A zero would look like the end of a text.
const UNKNOWN: u8 = 0xa5;

/// To move so many bytes takes about as long as one instruction.
const MOVED_IN_A_STEP: u64 = 16;

/// The registers that the calls of Linux use.
struct Places {
    result: VarNode,
    stack: VarNode,
    of_call: [VarNode; 4],
    of_system: [VarNode; 6],
}

pub struct Program {
    pub vm: Vm,
    pub world: World,
    pub rules: Rules,
    places: Places,
    translated: Translated,
}

impl Program {
    pub fn new(vm: Vm) -> Self {
        let find = |name| vm.cpu.arch.sleigh.get_varnode(name).expect("Ghidra describes the register");
        let places = Places { result: find("RAX"), stack: find("RSP"), of_call: ["RDI", "RSI", "RDX", "RCX"].map(find), of_system: ["RDI", "RSI", "RDX", "R10", "R8", "R9"].map(find) };
        Self { vm, world: World::default(), rules: Rules::default(), places, translated: Translated::default() }
    }

    /// `is_inside`: the program has its own code at the address, and it does not run. false: there is something else at the address.
    pub fn add_hook(&mut self, at: u64, hook: Hook, is_inside: bool) -> bool {
        let is_possible = is_inside || {
            let memory = &mut self.vm.cpu.mem;
            memory.map_memory_len(at, PAGE, Mapping { perm: perm::MAP | perm::INIT | perm::EXEC, value: 0 }) && memory.write_bytes(at, &RETURN, perm::NONE).is_ok()
        };
        self.vm.add_breakpoint(at);
        self.rules.hooks.insert(at, hook);
        is_possible
    }

    /// Icicle translates the code again when it runs.
    pub fn forget_translated(&mut self) {
        self.translated.forget_all(&mut self.vm);
    }

    /// Where the code is that the program ran.
    pub fn ran(&self) -> impl Iterator<Item = Range<u64>> {
        self.translated.ran(&self.vm)
    }

    pub fn is_at_hook(&self) -> bool {
        self.rules.hooks.contains_key(&self.vm.cpu.read_pc())
    }

    pub fn snapshot(&mut self) -> (Snapshot, World) {
        self.world.close_code(&mut self.vm.cpu);
        (self.vm.snapshot(), self.world.clone())
    }

    pub fn restore(&mut self, (snapshot, world): &(Snapshot, World)) {
        self.vm.restore(snapshot);
        let changing = std::mem::take(&mut self.world.changing);
        self.world = World { changing, ..world.clone() };
    }

    /// Runs until so many instructions ran since the start, or until something else stops the program.
    /// `breakpoints`: where to stop. The one where the program already is does not count.
    pub fn run(&mut self, steps: u64, breakpoints: &HashSet<u64>) -> Reason {
        let mut is_first = true;
        loop {
            self.translated.update(&mut self.vm, &self.world);
            let at = self.vm.cpu.read_pc();
            let is_breakpoint = !is_first && breakpoints.contains(&at);
            is_first = false;
            if !is_breakpoint && let Some(hook) = self.rules.hooks.get(&at).copied() {
                match self.follow(at, hook) {
                    None => continue,
                    Some(reason) => return reason,
                }
            }
            if self.vm.cpu.mem.get_perm(at) & perm::EXEC == 0 {
                return Reason::Execute(at);
            }
            if self.work() >= steps {
                return Reason::Step;
            }
            if is_breakpoint {
                return Reason::Breakpoint;
            }
            if let Some(reason) = self.run_code(at, steps) {
                return reason;
            }
        }
    }

    /// How many instructions ran. For a fuzzer, which must not wait for a slow input, also what gander did for the program counts.
    pub fn work(&self) -> u64 {
        self.vm.cpu.icount() + if self.rules.is_fuzzing { memory::moved() / MOVED_IN_A_STEP } else { 0 }
    }

    /// Runs the code of the program. None: it goes on.
    fn run_code(&mut self, at: u64, steps: u64) -> Option<Reason> {
        let exit = if self.vm.remove_breakpoint(at) {
            let exit = self.vm.step(1);
            self.vm.add_breakpoint(at);
            exit
        } else {
            self.vm.icount_limit = steps;
            let exit = self.vm.run();
            self.vm.icount_limit = u64::MAX;
            exit
        };
        let exit = self.finish_loads(exit);
        let exit = self.finish_writes_to_code(exit);
        match Reason::of(exit) {
            Reason::Step | Reason::Breakpoint => None,
            Reason::SystemCall => self.answer_system(),
            Reason::Fault(Fault::Read(from)) => Some(Reason::Fault(self.first_bad(from, perm::READ).map_or(Fault::TooMuch, Fault::Read))),
            Reason::Fault(Fault::Write(to)) => Some(Reason::Fault(self.first_bad(to, perm::WRITE).map_or(Fault::TooMuch, Fault::Write))),
            reason => Some(reason),
        }
    }

    /// Does what a function outside of the program would do. None: the program goes on.
    fn follow(&mut self, at: u64, hook: Hook) -> Option<Reason> {
        let arguments = self.places.of_call.map(|place| self.vm.cpu.read_var::<u64>(place));
        let result = match hook.answer {
            Some(Answer::Result(result)) => Some(Ok(result)),
            Some(Answer::Simulation(function)) => function.run(&mut self.world, &mut self.vm.cpu, arguments),
            None => None,
        };
        let stack = self.vm.cpu.read_var::<u64>(self.places.stack);
        let back = result.map(|result| result.and_then(|result| Ok((result, memory::read_word(&mut self.vm.cpu, stack)?))));
        match (back, hook.otherwise) {
            (Some(Ok((result, back))), _) => {
                self.vm.cpu.write_var(self.places.result, result);
                self.vm.cpu.write_var(self.places.stack, stack.wrapping_add(WORD));
                self.go_to(back);
                None
            }
            (Some(Err(fault)), _) => Some(Reason::Fault(fault)),
            (None, Some(function)) => {
                let call = Call { to: at, steps: self.vm.cpu.icount(), stack, registers: if self.rules.is_fuzzing { vec![] } else { registers::read_all(&mut self.vm.cpu) } };
                self.world.add_call(call);
                self.go_to(function);
                None
            }
            (None, None) => Some(Reason::Execute(at)),
        }
    }

    fn answer_system(&mut self) -> Option<Reason> {
        let cpu = &mut self.vm.cpu;
        let at = cpu.read_pc();
        // For Ghidra, `int3` and `int 0x80` ask the system too.
        let mut instruction = [0; SYSTEM_CALL.len()];
        if cpu.mem.read_bytes(at, &mut instruction, perm::NONE).is_err() || instruction != SYSTEM_CALL {
            return Some(Reason::NotInstruction);
        }
        if at < self.rules.linux_from {
            return Some(Reason::SystemCall);
        }
        let number = cpu.read_var::<u64>(self.places.result);
        let arguments = self.places.of_system.map(|place| cpu.read_var::<u64>(place));
        match system::answer(&self.rules, &mut self.world, cpu, number, arguments) {
            Ok(Some(result)) => {
                cpu.write_var(self.places.result, result);
                self.go_to(at + SYSTEM_CALL.len() as u64);
                None
            }
            Ok(None) => Some(Reason::SystemCall),
            Err(fault) => Some(Reason::Fault(fault)),
        }
    }

    /// The path of the system call that stopped the program, when only the user knows if there is such a file.
    pub fn unknown_path(&mut self) -> Option<Vec<u8>> {
        let cpu = &mut self.vm.cpu;
        let number = cpu.read_var::<u64>(self.places.result);
        let arguments = self.places.of_system.map(|place| cpu.read_var::<u64>(place));
        path_calls::unknown_path(&self.world.files, cpu, number, arguments)
    }

    /// The instruction of the program that stopped, or the one after the call that got to other code. 0: nobody knows, because the program lost its way. `code`: the addresses of its files.
    pub fn place(&mut self, code: &[Range<u64>]) -> u64 {
        let is_code = |at: u64| code.iter().any(|range| range.contains(&at));
        let at = self.vm.cpu.read_pc();
        if is_code(at) && !self.rules.hooks.contains_key(&at) {
            return at;
        }
        let stack = self.vm.cpu.read_var::<u64>(self.places.stack);
        // A call that `otherwise` answers is the first one outside of the program.
        let mut back = memory::read_word(&mut self.vm.cpu, stack).unwrap_or(0);
        if !is_code(back) && let Some(call) = self.world.calls.iter().rfind(|call| call.stack >= stack) {
            back = memory::read_word(&mut self.vm.cpu, call.stack).unwrap_or(0);
        }
        if is_code(back) { back } else { 0 }
    }

    pub fn go_to(&mut self, at: u64) {
        go_to(&mut self.vm.cpu, at);
    }

    /// Lets a load finish that starts in good memory and goes over its end, when its address is a multiple of its size.
    /// Such a load can never fail in a real processor, and fast code does it on purpose. Valgrind has the same rule.
    fn finish_loads(&mut self, mut exit: VmExit) -> VmExit {
        while let VmExit::UnhandledException((Code::ReadPerm | Code::ReadUnmapped, at)) = exit {
            let size = self.access_size();
            let bad: Vec<_> = (at..at.saturating_add(size)).filter(|at| self.vm.cpu.mem.get_perm(*at) & perm::READ == 0).map(|at| (at, self.vm.cpu.mem.get_perm(at))).collect();
            if size < WORD || !at.is_multiple_of(size) || bad.len() as u64 == size || bad.iter().any(|(_, before)| before & perm::MAP == 0) {
                break;
            }
            for (at, before) in &bad {
                self.vm.cpu.mem.write_bytes(*at, &[UNKNOWN], perm::NONE).expect("the memory exists");
                memory::allow(&mut self.vm.cpu, *at, 1, before | perm::READ);
            }
            exit = self.vm.step(1);
            for (at, before) in &bad {
                memory::allow(&mut self.vm.cpu, *at, 1, *before);
            }
        }
        exit
    }

    /// Lets the program change code that already ran, when it can write there. Icicle does not let it.
    fn finish_writes_to_code(&mut self, mut exit: VmExit) -> VmExit {
        while let VmExit::UnhandledException((Code::WritePerm | Code::SelfModifyingCode, at)) = exit {
            let size = self.access_size();
            if size == 0 || !self.world.open_code(&mut self.vm.cpu, at, size) {
                break;
            }
            exit = self.vm.step(0); // only the rest of this instruction, because the next one can be one that it changed
        }
        exit
    }

    /// An instruction that fails says only where the memory that it uses starts. None: the program can use all of it, and Icicle has no more memory for the page.
    fn first_bad(&self, at: u64, needed: u8) -> Option<u64> {
        memory::first_without(&self.vm.cpu, at, self.access_size().max(1), needed)
    }

    /// How many bytes the part of the instruction where the program stopped uses. 0: it uses no memory.
    fn access_size(&self) -> u64 {
        let block = self.vm.code.blocks.get(self.vm.cpu.block_id as usize);
        let Some(part) = block.and_then(|block| block.pcode.instructions.get(self.vm.cpu.block_offset as usize)) else { return 0 };
        match part.op {
            pcode::Op::Load(_) => part.output.size.into(),
            pcode::Op::Store(_) => part.inputs.second().size().into(),
            _ => 0,
        }
    }
}

/// Icicle has to look for the code again.
fn go_to(cpu: &mut Cpu, at: u64) {
    cpu.write_pc(at);
    cpu.block_id = u64::MAX;
    cpu.block_offset = 0;
}
