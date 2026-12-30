//! The memory that `malloc` gives.
use std::{collections::BTreeMap, ops::Range};

use icicle_vm::cpu::{Cpu, mem::{Mapping, perm}};

use crate::memory::{Fault, allow};

pub const ALIGNMENT: u64 = 16;
/// What `malloc` refuses. No normal function asks for so much.
const MAX_SIZE: u64 = 1 << 32;
/// All the addresses for blocks.
const SPACE: u64 = 0x60_0000_0000;
/// All that `brk` can give.
const BREAK_SPACE: u64 = 0x4000_0000;
const NOTHING: u8 = perm::MAP | perm::INIT;
const DATA: u8 = NOTHING | perm::READ | perm::WRITE;

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Block {
    pub at: u64,
    pub size: u64,
    pub is_free: bool,
}

/// The program can use exactly the bytes that it asked for. It cannot use what is between two blocks, or a block
/// after `free`, and no address is given twice. So the instruction that uses memory in a wrong way stops the program.
#[derive(Clone, Default)]
pub struct Heap {
    start: u64,
    /// Where the next block can go.
    end: u64,
    blocks: BTreeMap<u64, (u64, bool)>,
}

impl Heap {
    /// false: there is something at these addresses.
    pub fn start(cpu: &mut Cpu, at: u64) -> Option<Self> {
        let is_new = cpu.mem.map_memory_len(at, SPACE + BREAK_SPACE, Mapping { perm: NOTHING, value: 0 });
        is_new.then(|| Self { start: at, end: at, blocks: BTreeMap::new() })
    }

    /// Any address where a block can be.
    pub fn has(&self, at: u64) -> bool {
        (self.start..self.start + SPACE + BREAK_SPACE).contains(&at)
    }

    /// The bytes of blocks that are not free.
    pub fn used_within(&self, start: u64, end: u64) -> impl Iterator<Item = Range<u64>> {
        let before = self.blocks.range(..start).next_back().into_iter();
        let used = before.chain(self.blocks.range(start..end)).filter(|(_, (_, is_free))| !is_free);
        used.map(move |(at, (size, _))| (*at).max(start)..(at + size).min(end)).filter(|part| !part.is_empty())
    }

    /// The first address after all the blocks.
    pub fn end(&self) -> u64 {
        self.end
    }

    /// The bytes are zeros. `alignment`: a power of 2. 0: it is too much.
    pub fn allocate(&mut self, cpu: &mut Cpu, size: u64, alignment: u64) -> u64 {
        if size > MAX_SIZE || alignment > MAX_SIZE || !alignment.is_power_of_two() {
            return 0;
        }
        // A large block has more bytes around it, because an index that is wrong can be far from its end.
        let between = (size / 8).clamp(32, 2048);
        let at = (self.end + between).next_multiple_of(alignment.max(ALIGNMENT));
        let end = at + size + between;
        if end > self.start + SPACE {
            return 0;
        }
        allow(cpu, at, size, DATA);
        self.blocks.insert(at, (size, false));
        self.end = end;
        at
    }

    pub fn free(&mut self, cpu: &mut Cpu, at: u64) -> Result<(), Fault> {
        match self.blocks.get_mut(&at) {
            Some((size, is_free)) if !*is_free => {
                allow(cpu, at, *size, NOTHING);
                *is_free = true;
                Ok(())
            }
            _ => Err(Fault::Free(at)),
        }
    }

    /// Moves the end of the memory that `brk` gives, which is after all the blocks, and gives where it is now. `size`: how much there was. When it cannot be at `to`, it does not move.
    pub fn move_break(&self, cpu: &mut Cpu, size: &mut u64, to: u64) -> u64 {
        let start = self.start + SPACE;
        if let Some(new) = to.checked_sub(start).filter(|new| *new <= BREAK_SPACE) {
            let (low, high) = (new.min(*size), new.max(*size));
            allow(cpu, start + low, high - low, if new > *size { DATA } else { NOTHING });
            *size = new;
        }
        start + *size
    }

    /// The size of a block that is not free.
    pub fn size_of(&self, at: u64) -> Result<u64, Fault> {
        self.blocks.get(&at).filter(|(_, is_free)| !is_free).map(|(size, _)| *size).ok_or(Fault::Free(at))
    }

    /// The block that has an address, or the nearest one.
    pub fn nearest(&self, at: u64) -> Option<Block> {
        if at < self.start || at >= self.start + SPACE {
            return None;
        }
        let block = |(at, (size, is_free)): (&u64, &(u64, bool))| Block { at: *at, size: *size, is_free: *is_free };
        let before = self.blocks.range(..=at).next_back().map(block);
        let after = self.blocks.range(at..).next().map(block);
        match (before, after) {
            (Some(before), Some(after)) if at >= before.at + before.size && after.at - at < at - before.at - before.size => Some(after),
            (before, after) => before.or(after),
        }
    }
}
