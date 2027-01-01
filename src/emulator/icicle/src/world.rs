//! What is outside of the program: the functions of other libraries, and the system.
use std::{cell::Cell, collections::{BTreeSet, HashMap}, ops::Range, rc::Rc};

use icicle_vm::cpu::{Cpu, mem::perm};

use crate::{areas::{Area, Areas, permissions_of}, files::Files, heap::{DATA, Heap}, libc::Function, memory::{self, Fault, PAGE}, refusal::{NO_MEMORY, Refusal}};

/// Windows gives memory at multiples of this, and some programs find the start of a block so. For Linux, any page is good.
const ADDRESSES: u64 = 0x1_0000;
/// To read, write and run.
const ACCESSES: u64 = 7;

/// What happens at the first instruction of a function that does not run.
#[derive(Clone, Copy)]
pub struct Hook {
    pub answer: Option<Answer>,
    /// The function to run when there is no answer.
    pub otherwise: Option<u64>,
}

#[derive(Clone, Copy)]
pub enum Answer {
    Simulation(Function),
    /// The function gives this back and does nothing.
    Result(u64),
}

/// What does not change while the program runs.
#[derive(Default)]
pub struct Rules {
    pub hooks: HashMap<u64, Hook>,
    /// What the user gives as the results of system calls, by their numbers.
    pub results: HashMap<u64, u64>,
    /// Only code from this address on makes system calls of Linux. Before it is a program for another system.
    pub linux_from: u64,
    /// What the program reads from its standard input. None: the user did not say it.
    pub input: Option<Rc<Vec<u8>>>,
    /// How many instructions ran before the start of the function, which the clock also counts.
    pub steps_before: u64,
    /// Nobody looks at the registers of the calls, and they take long.
    pub is_fuzzing: bool,
}

/// A call to a function that runs in the place of another one.
#[derive(Clone)]
pub struct Call {
    /// The address that the program called.
    pub to: u64,
    /// When it ran, by the instructions before it.
    pub steps: u64,
    pub stack: u64,
    pub registers: Vec<Vec<u8>>,
}

/// What changes. It goes back when the program does. The parts that can be large cost nothing to copy until they change.
#[derive(Clone, Default)]
pub struct World {
    pub heap: Heap,
    pub areas: Areas,
    /// Which code the program has. Another number: there can be other instructions in `changing`.
    pub code: Code,
    /// The pages whose code changed at some time. This does not go back with the program.
    pub changing: BTreeSet<u64>,
    /// How much memory the program has from `brk`.
    pub break_size: u64,
    /// Where the thread variables of the program start.
    pub thread_start: u64,
    /// What the program wrote for the user to read.
    pub output: Rc<Vec<u8>>,
    pub files: Files,
    /// The calls that did not return, from the first one. The last ones can have returned, and then the stack is above them.
    pub calls: Vec<Rc<Call>>,
    /// The two sides of each comparison of a simulated function, when a fuzzer wants them.
    pub keeps_compared: bool,
    pub compared: Vec<[Vec<u8>; 2]>,
}

/// No two are the same, also after the program goes back. The first one is what the client loads.
#[derive(Clone, Copy, Default, PartialEq)]
pub struct Code(u64);

impl Code {
    pub fn another() -> Self {
        thread_local! {
            static LAST: Cell<u64> = const { Cell::new(0) };
        }
        LAST.set(LAST.get() + 1);
        Self(LAST.get())
    }
}

impl World {
    /// Gives the program some pages. `asked`: what it wants to do with them, as `mmap` gets it. `bytes`: what they start with. The rest is zeros.
    pub fn map(&mut self, cpu: &mut Cpu, size: u64, asked: u64, bytes: &[u8]) -> Result<u64, Refusal> {
        let at = self.heap.allocate(cpu, size, ADDRESSES);
        if at == 0 {
            return Err(NO_MEMORY);
        }
        memory::write(cpu, at, bytes)?; // no code of the program was there before
        self.areas.add(at, size, permissions_of(asked & ACCESSES), !bytes.is_empty());
        self.protect(cpu, at, at + size, permissions_of(asked));
        Ok(at)
    }

    /// Whether nobody gave the program a byte that is next to its memory: around a block, in one that is free, or right after an argument.
    pub fn is_next_to_memory(&self, cpu: &Cpu, at: u64) -> bool {
        self.areas.within(at, at.saturating_add(1)).is_empty() && (cpu.mem.get_perm(at) & perm::MAP != 0 || !self.areas.within(at.saturating_sub(1), at).is_empty())
    }

    /// What the program has in some pages. None: it has nothing in one of them.
    pub fn areas_of(&mut self, start: u64, end: u64) -> Option<Vec<Area>> {
        for block in self.heap.used_within(start, end) {
            if !self.areas.has(block.start) {
                self.areas.add(block.start, block.end - block.start, DATA, false); // the program got it from `malloc`
            }
        }
        Some(self.areas.within(start, end)).filter(|areas| covers_pages(areas, start, end))
    }

    /// Changes what the program can do with the bytes that it has in some pages. false: it has none in one of them.
    pub fn protect(&mut self, cpu: &mut Cpu, start: u64, end: u64, permissions: u8) -> bool {
        let Some(areas) = self.areas_of(start, end) else { return false };
        for part in areas.iter().map(|area| area.start..area.end) {
            if (cpu.mem.get_perm(part.start) | permissions) & perm::EXEC != 0 {
                self.change_code(&part);
            }
            memory::allow(cpu, part.start, part.end - part.start, permissions);
        }
        self.areas.change(start, end, permissions);
        true
    }

    /// Puts zeros in memory of the program, also where it cannot write. What came from a file would get the bytes of the file again, and gander does not have them.
    pub fn clear(&mut self, cpu: &mut Cpu, areas: &[Area]) -> Result<(), Refusal> {
        if areas.iter().any(|area| area.is_of_file) {
            return Err(Refusal::Unknown);
        }
        for area in areas {
            self.protect(cpu, area.start, area.end, DATA);
            memory::clear(cpu, area.start, area.end)?;
            self.protect(cpu, area.start, area.end, area.permissions);
        }
        Ok(())
    }

    /// Memory that the program can write and run must not change without a new `code` after a snapshot, because the program can go back to it. So the first write to each page needs `open_code`.
    pub fn close_code(&self, cpu: &mut Cpu) {
        for area in self.areas.all().filter(|area| area.permissions & perm::WRITE != 0 && area.permissions & perm::EXEC != 0) {
            memory::allow(cpu, area.start, area.end - area.start, area.permissions & !perm::WRITE);
        }
    }

    /// Icicle does not let the program write where it has translated code. After this, it can. false: the program cannot write there anyway, or nothing is translated.
    pub fn open_code(&mut self, cpu: &mut Cpu, at: u64, size: u64) -> bool {
        let mut has_opened = false;
        for area in self.areas.within(at & !(PAGE - 1), (at + size).next_multiple_of(PAGE)) {
            let is_closed = area.permissions & perm::WRITE != 0 && memory::first_without(cpu, area.start, area.end - area.start, perm::WRITE).is_some();
            if is_closed {
                memory::allow(cpu, area.start, area.end - area.start, area.permissions);
                self.change_code(&(area.start..area.end));
                has_opened = true;
            }
        }
        has_opened
    }

    fn change_code(&mut self, changed: &Range<u64>) {
        self.code = Code::another();
        self.changing.extend((changed.start & !(PAGE - 1)..changed.end).step_by(PAGE as usize));
    }

    /// The code there can be another one now.
    pub fn is_changing(&self, start: u64, end: u64) -> bool {
        self.changing.range(start & !(PAGE - 1)..end).next().is_some()
    }

    /// As the program would do it, so also over code that already ran.
    pub fn write(&mut self, cpu: &mut Cpu, at: u64, bytes: &[u8]) -> Result<(), Fault> {
        self.change(cpu, |cpu| memory::write(cpu, at, bytes))
    }

    pub fn fill(&mut self, cpu: &mut Cpu, at: u64, byte: u8, size: u64) -> Result<(), Fault> {
        self.change(cpu, |cpu| memory::fill(cpu, at, byte, size))
    }

    fn change(&mut self, cpu: &mut Cpu, write: impl Fn(&mut Cpu) -> Result<(), Fault>) -> Result<(), Fault> {
        loop {
            match write(cpu) {
                Err(Fault::Write(at)) if self.open_code(cpu, at, 1) => {}
                result => return result,
            }
        }
    }

    /// Takes back a block of the heap, and the code in it.
    pub fn free(&mut self, cpu: &mut Cpu, at: u64) -> Result<(), Fault> {
        let end = at + self.heap.size_of(at)?;
        if self.areas.has(at) {
            for area in self.areas.within(at, end) {
                if area.permissions & perm::EXEC != 0 {
                    self.change_code(&(area.start..area.end));
                }
            }
            self.areas.remove(at);
        }
        self.heap.free(cpu, at)
    }

    /// `brk`: moves the end of its memory, and gives where it is now.
    pub fn move_break(&mut self, cpu: &mut Cpu, to: u64) -> u64 {
        let before = self.heap.break_start() + self.break_size;
        let now = self.heap.move_break(cpu, &mut self.break_size, to);
        if now > before {
            self.areas.add(before, now - before, DATA, false);
        } else if now < before {
            self.areas.cut(now, before);
        }
        now
    }

    pub fn add_call(&mut self, call: Call) {
        while self.calls.last().is_some_and(|last| last.stack <= call.stack) {
            self.calls.pop();
        }
        self.calls.push(Rc::new(call));
    }
}

/// The parts are in order, and each page from `start` to `end` has bytes of one of them.
fn covers_pages(parts: &[Area], start: u64, end: u64) -> bool {
    let mut covered = start;
    for part in parts {
        if part.start & !(PAGE - 1) > covered {
            return false;
        }
        covered = part.end.next_multiple_of(PAGE);
    }
    covered >= end
}
