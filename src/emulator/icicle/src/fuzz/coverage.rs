//! Which code an input runs, and how many times.
use std::{hash::{DefaultHasher, Hasher}, ops::Range};

use icicle_fuzzing::coverage::AFLHitCountsBuilder;
use icicle_vm::Vm;

const SIZE: usize = 1 << 16;
const WORD: usize = 8;

pub struct Coverage {
    /// How many times each jump from a block to another one ran, by a hash of both. The code of the program writes it, so it stays at its address.
    counts: *mut u8,
    /// The groups of counts that some input had for each jump, one bit for each group.
    seen: Vec<u8>,
}

impl Coverage {
    /// `code`: the addresses of the program and its libraries. It does not count the libc of gander.
    pub fn new(vm: &mut Vm, code: Vec<Range<u64>>) -> Self {
        let counts = Box::leak(vec![0; SIZE].into_boxed_slice()).as_mut_ptr();
        AFLHitCountsBuilder::new().filter(move |block| code.iter().any(|file| file.contains(&block.start))).finish(vm, counts, SIZE as u32);
        Self { counts, seen: vec![0; SIZE] }
    }

    pub fn clear(&mut self) {
        self.counts().fill(0);
    }

    /// Puts each count in its group, and gives a number that is the same for inputs that run the same code about as many times.
    pub fn finish(&mut self) -> u64 {
        let mut hash = DefaultHasher::new();
        for (i, word) in self.counts().chunks_exact_mut(WORD).enumerate() {
            if word != [0; WORD] {
                word.iter_mut().for_each(|count| *count = group(*count));
                hash.write_usize(i);
                hash.write(word);
            }
        }
        hash.finish()
    }

    /// After `finish`. Whether the input did something that no other one did.
    pub fn add(&mut self) -> bool {
        let counts = unsafe { std::slice::from_raw_parts(self.counts, SIZE) };
        let mut is_new = false;
        for (now, seen) in counts.chunks_exact(WORD).zip(self.seen.chunks_exact_mut(WORD)) {
            if now != [0; WORD] {
                for (now, seen) in now.iter().zip(seen) {
                    is_new |= *now & !*seen != 0;
                    *seen |= now;
                }
            }
        }
        is_new
    }

    fn counts(&mut self) -> &mut [u8] {
        // Safety: `new` made it with this size, and no code runs while someone has it.
        unsafe { std::slice::from_raw_parts_mut(self.counts, SIZE) }
    }
}

/// The groups of AFL. A loop that runs 40 times and one of 41 are the same.
fn group(count: u8) -> u8 {
    match count {
        0 => 0,
        1 => 1,
        2 => 2,
        3 => 4,
        4..=7 => 8,
        8..=15 => 16,
        16..=31 => 32,
        32..=127 => 64,
        _ => 128,
    }
}
