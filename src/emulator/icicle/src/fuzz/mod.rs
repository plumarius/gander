//! Runs the program again and again with other bytes, and keeps the inputs that run new code and the ones that stop it.
mod comparisons;
mod coverage;
mod mutate;
mod places;
mod random;

use std::{collections::{HashSet, VecDeque}, ops::Range, time::{Duration, Instant}};

use icicle_vm::{Snapshot, cpu::mem::{Mapping, perm}};

use crate::{
    memory::{self, PAGE},
    program::Program,
    registers,
    stop::Reason,
    world::World,
};
use comparisons::{Comparisons, Replacement, replacements, words};
use coverage::Coverage;
use mutate::{Material, another_like, mutate};
use places::Places;
use random::Random;

const DATA: u8 = perm::MAP | perm::INIT | perm::READ | perm::WRITE;
/// An input that takes longer than this many times the slowest one of the user does not end.
const TIMES_SLOWER: u64 = 20;
const SHORTEST_LIMIT: u64 = 1_000_000;
const LONGEST_LIMIT: u64 = 100_000_000;
const MAX_WORDS: usize = 2000;
/// How many changes wait at most. When there are more, some of them never run.
const MAX_WAITING: usize = 20_000;
/// A range of the input that is not longer can be looked at one byte at a time.
const SHORT_RANGE: usize = 16;

/// Where the program gets the input.
pub enum InputPlace {
    /// `ends_with_zero`: a zero goes after the bytes, as in a text of C.
    Memory { at: u64, ends_with_zero: bool },
    /// The path of a file, which the program opens itself.
    File(Vec<u8>),
}

/// Where the program gets how many bytes the input has.
pub enum SizePlace {
    Register(usize),
    Memory(u64),
}

pub struct Setup {
    /// Where the bytes go that change, and how many there can be.
    pub input: InputPlace,
    pub longest: usize,
    pub sizes: Vec<SizePlace>,
    /// The addresses of the program and its libraries. New code in any of them is worth an input.
    pub code: Vec<Range<u64>>,
    /// The function ends when it goes there.
    pub end: u64,
    /// Two runs with the same number do the same.
    pub random: u64,
}

pub struct Entry {
    pub input: Vec<u8>,
    /// The bytes that change what the program does.
    focus: Vec<usize>,
}

/// A change of an input that waits.
struct Change { entry: usize, replacement: Replacement }

pub struct Fuzzer {
    setup: Setup,
    start: (Snapshot, World),
    coverage: Coverage,
    comparisons: Comparisons,
    random: Random,
    /// How many instructions an input can run, and the slowest input of the user.
    limit: u64,
    slowest: u64,
    pub runs: u64,
    pub corpus: Vec<Entry>,
    pub places: Places,
    /// Inputs from outside that did not run yet.
    seeds: VecDeque<Vec<u8>>,
    /// It makes its own inputs already. What comes from outside is then from another fuzzer, and not from the user.
    has_started: bool,
    /// The entries that nobody looked at yet. The ones of other fuzzers wait more, because those look at them too.
    unknown: VecDeque<usize>,
    unknown_of_others: VecDeque<usize>,
    /// How many new inputs to try before it looks at another entry.
    owed: u64,
    /// What the comparisons ask for, and single bytes with values that are often special.
    wanted: Vec<Change>,
    singles: VecDeque<Change>,
    words: Vec<Vec<u8>>,
}

impl Fuzzer {
    /// The program is at the first instruction of the function. None: there is something where the input goes.
    pub fn new(program: &mut Program, setup: Setup) -> Option<Self> {
        if let InputPlace::Memory { at, .. } = setup.input {
            let size = (setup.longest as u64 + 1).next_multiple_of(PAGE);
            if !program.vm.cpu.mem.map_memory_len(at, size, Mapping { perm: perm::MAP | perm::INIT, value: 0 }) {
                return None;
            }
        }
        let coverage = Coverage::new(&mut program.vm, setup.code.clone());
        let comparisons = Comparisons::new(&mut program.vm);
        // What was translated before does not count anything.
        program.forget_translated();
        program.rules.is_fuzzing = true;
        program.world.keeps_compared = true;
        Some(Self {
            random: Random::new(setup.random), setup, start: program.snapshot(), coverage, comparisons, limit: LONGEST_LIMIT, slowest: 0, runs: 0,
            corpus: vec![], places: Places::default(), seeds: VecDeque::new(), has_started: false, unknown: VecDeque::new(), unknown_of_others: VecDeque::new(), owed: 0, wanted: vec![], singles: VecDeque::new(), words: vec![],
        })
    }

    pub fn add_seed(&mut self, mut input: Vec<u8>) {
        input.truncate(self.setup.longest);
        self.seeds.push_back(input);
    }

    /// The code that ran, as ranges of addresses. Icicle only translates what the program gets to.
    pub fn reached(&self, program: &Program) -> Vec<Range<u64>> {
        program.ran().filter(|block| self.setup.code.iter().any(|file| file.contains(&block.start))).collect()
    }

    /// Goes on for some time, or until someone interrupts it.
    pub fn run(&mut self, program: &mut Program, time: Duration) {
        let end = Instant::now() + time;
        while Instant::now() < end && !program.vm.interrupt_flag.load(std::sync::atomic::Ordering::Relaxed) {
            if let Some(input) = self.seeds.pop_front() {
                self.try_seed(program, input);
                continue;
            }
            self.has_started = true;
            // Half of the runs for each. To look at an entry can take a hundred of them, and what it gives must also get its turn.
            if self.owed == 0 && let Some(entry) = self.unknown.pop_front().or_else(|| self.unknown_of_others.pop_front()) {
                let before = self.runs;
                self.look_at(program, entry);
                self.owed = self.runs - before;
            } else {
                let input = self.make_input();
                self.try_input(program, &input);
                self.owed = self.owed.saturating_sub(1);
            }
        }
    }

    fn try_seed(&mut self, program: &mut Program, input: Vec<u8>) {
        if self.has_started {
            let count = self.unknown.len();
            self.try_input(program, &input);
            self.unknown_of_others.extend(self.unknown.drain(count..));
            return;
        }
        self.limit = LONGEST_LIMIT;
        self.try_input(program, &input);
        let steps = program.work();
        if steps < LONGEST_LIMIT {
            self.slowest = self.slowest.max(steps);
        }
        self.limit = (self.slowest * TIMES_SLOWER).clamp(SHORTEST_LIMIT, LONGEST_LIMIT);
    }

    fn make_input(&mut self) -> Vec<u8> {
        let change = match self.random.below(3) {
            0 if !self.wanted.is_empty() => Some(self.wanted.swap_remove(self.random.below(self.wanted.len()))),
            1 => self.singles.pop_front(),
            _ => None,
        };
        if let Some(Change { entry, replacement: Replacement { at, size, bytes } }) = change {
            let mut input = self.corpus[entry].input.clone();
            input.splice(at..at + size, bytes);
            input.truncate(self.setup.longest);
            return input;
        }
        if self.corpus.is_empty() {
            return vec![];
        }
        // The newest ones have more that nobody tried.
        let count = self.corpus.len();
        let entry = &self.corpus[if self.random.one_in(2) { count - 1 - self.random.below(count.min(SHORT_RANGE)) } else { self.random.below(count) }];
        mutate(&mut self.random, &entry.input, &entry.focus, &Material { corpus: &self.corpus, words: &self.words, longest: self.setup.longest })
    }

    /// Finds which bytes of an entry change what the program does, and what the program compares them with.
    fn look_at(&mut self, program: &mut Program, entry: usize) {
        let input = self.corpus[entry].input.clone();
        let (colored, focus) = self.color(program, &input);
        for at in &focus {
            let now = input[*at];
            for value in [now.wrapping_add(1), now.wrapping_sub(1), now / 2, now.wrapping_mul(2), 0, 1, 0x10, 0x7f, 0x80, 0xff] {
                if value != now && self.singles.len() < MAX_WAITING {
                    self.singles.push_back(Change { entry, replacement: Replacement { at: *at, size: 1, bytes: vec![value] } });
                }
            }
        }
        self.corpus[entry].focus = focus;

        let [of_input, of_colored] = [&input, &colored].map(|input| {
            self.comparisons.clear();
            self.try_input(program, input);
            self.comparisons.take(std::mem::take(&mut program.world.compared))
        });
        for word in words(&of_input) {
            if self.words.len() < MAX_WORDS && !self.words.contains(&word) {
                self.words.push(word);
            }
        }
        for replacement in replacements(&input, &of_input, &colored, &of_colored) {
            if self.wanted.len() < MAX_WAITING {
                self.wanted.push(Change { entry, replacement });
            }
        }
    }

    /// Gives another input that runs the same code with other bytes where it can, and the bytes that it could not change.
    /// It tries large ranges first, and then the halves of those that matter.
    fn color(&mut self, program: &mut Program, input: &[u8]) -> (Vec<u8>, Vec<usize>) {
        let path = self.try_input(program, input);
        let slow = program.work().saturating_mul(3);
        let mut colored = input.to_vec();
        let mut focus = vec![];
        let mut ranges = VecDeque::from([0..input.len()]);
        // The first inputs are the ones that all the others come from.
        let mut left = (input.len() / 256 + 40).max(3000 / self.corpus.len());
        while let Some(range) = ranges.pop_front() {
            if range.is_empty() {
                continue;
            }
            if left == 0 {
                if range.len() <= SHORT_RANGE {
                    focus.extend(range);
                }
                continue;
            }
            left -= 1;
            let mut other = colored.clone();
            other[range.clone()].iter_mut().for_each(|byte| *byte = another_like(&mut self.random, *byte));
            if self.try_input(program, &other) == path && program.work() <= slow {
                colored = other;
            } else if range.len() == 1 {
                focus.push(range.start);
            } else {
                let middle = range.start + range.len() / 2;
                ranges.extend([range.start..middle, middle..range.end]);
            }
        }
        (colored, focus)
    }

    /// Runs the program once, and keeps the input if it is worth it. Gives the number of the code that ran.
    fn try_input(&mut self, program: &mut Program, input: &[u8]) -> Option<u64> {
        let reason = self.run_once(program, input);
        if reason == Reason::Interrupted {
            return None;
        }
        self.runs += 1;
        let path = self.coverage.finish();
        let is_end = reason == Reason::Execute(self.setup.end);
        if !is_end {
            self.places.add(program, &self.setup.code, reason, input);
        }
        // An input that stops the program hides what comes after, but the first one is all there is.
        let is_good = is_end || !matches!(reason, Reason::Fault(_) | Reason::Step | Reason::Division);
        if self.corpus.is_empty() || (is_good && self.coverage.add()) {
            self.unknown.push_back(self.corpus.len());
            self.corpus.push(Entry { input: input.to_vec(), focus: vec![] });
        }
        Some(path)
    }

    fn run_once(&mut self, program: &mut Program, input: &[u8]) -> Reason {
        program.restore(&self.start);
        program.vm.cpu.mem.mapping_changed = false; // the code is the same, and Icicle would look for all of it again
        self.coverage.clear();
        let cpu = &mut program.vm.cpu;
        match &self.setup.input {
            InputPlace::Memory { at, ends_with_zero } => {
                cpu.mem.write_bytes(*at, input, perm::NONE).expect("the memory of the input exists");
                memory::allow(cpu, *at, input.len() as u64 + u64::from(*ends_with_zero), DATA);
            }
            InputPlace::File(path) => program.world.files.give(path, input.to_vec()),
        }
        for place in &self.setup.sizes {
            let bytes = (input.len() as u64).to_le_bytes();
            match place {
                SizePlace::Register(number) => assert!(registers::write(cpu, *number, &bytes)),
                SizePlace::Memory(at) => cpu.mem.write_bytes(*at, &bytes, perm::NONE).expect("the stack exists"),
            }
        }
        memory::forget_moved();
        let limit = program.work() + self.limit;
        program.run(limit, &HashSet::new())
    }
}
