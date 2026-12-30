//! What is outside of the program: the functions of other libraries, and the system.
use std::{collections::HashMap, rc::Rc};

use crate::{heap::Heap, libc::Function};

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
    pub input: Option<Vec<u8>>,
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
    /// How much memory the program has from `brk`.
    pub break_size: u64,
    /// Where the thread variables of the program start.
    pub thread_start: u64,
    /// What the program wrote for the user to read.
    pub output: Rc<Vec<u8>>,
    /// How many bytes of the input the program read.
    pub taken: usize,
    /// The calls that did not return, from the first one. The last ones can have returned, and then the stack is above them.
    pub calls: Vec<Rc<Call>>,
    /// The two sides of each comparison of a simulated function, when a fuzzer wants them.
    pub keeps_compared: bool,
    pub compared: Vec<[Vec<u8>; 2]>,
}

impl World {
    pub fn add_call(&mut self, call: Call) {
        while self.calls.last().is_some_and(|last| last.stack <= call.stack) {
            self.calls.pop();
        }
        self.calls.push(Rc::new(call));
    }
}
