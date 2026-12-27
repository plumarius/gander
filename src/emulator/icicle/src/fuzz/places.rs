//! Where inputs stopped the program before its end.
use std::{collections::HashMap, mem::Discriminant, ops::Range};

use crate::{memory::Fault, program::Program, stop::Reason};

pub struct Place {
    pub reason: Reason,
    /// The instruction of the program, or the one after its call to another function.
    pub at: u64,
    pub inputs: u64,
    /// The shortest input that gets there.
    pub shortest: Vec<u8>,
}

#[derive(Default)]
pub struct Places {
    pub all: Vec<Place>,
    /// Two inputs are the same when the same instruction stops them in the same way. A bug can have many places.
    known: HashMap<(u64, Discriminant<Reason>, Option<Discriminant<Fault>>), usize>,
}

impl Places {
    pub fn add(&mut self, program: &mut Program, code: &[Range<u64>], reason: Reason, input: &[u8]) {
        // An input that does not end can be anywhere when its time ends.
        let at = if reason == Reason::Step { 0 } else { program.place(code) };
        let fault = if let Reason::Fault(fault) = reason { Some(std::mem::discriminant(&fault)) } else { None };
        let index = *self.known.entry((at, std::mem::discriminant(&reason), fault)).or_insert(self.all.len());
        if index == self.all.len() {
            self.all.push(Place { reason, at, inputs: 0, shortest: input.to_vec() });
        }
        let place = &mut self.all[index];
        place.inputs += 1;
        if input.len() < place.shortest.len() {
            place.shortest = input.to_vec();
            place.reason = reason;
        }
    }
}
