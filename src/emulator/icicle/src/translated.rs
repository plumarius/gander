//! The code that Icicle has translated. It never looks again if the instructions are the same.
use std::{collections::BTreeSet, ops::Range};

use icicle_vm::Vm;

use crate::world::{Code, World};

/// How many old blocks Icicle can keep. It looks at all of them for each breakpoint.
const MOST_FORGOTTEN: usize = 20_000;

#[derive(Default)]
pub struct Translated {
    of: Code,
    forgotten: usize,
    /// The blocks that Icicle does not have any more.
    ran: BTreeSet<(u64, u64)>,
}

impl Translated {
    /// Forgets the code that can be another one now, before the program goes on.
    pub fn update(&mut self, vm: &mut Vm, world: &World) {
        if self.of == world.code {
            return;
        }
        self.of = world.code;
        let Vm { code, jit, .. } = &mut *vm;
        let is_changing = |start: u64, end: u64| world.changing.iter().any(|range| start < range.end && range.start < end);
        let blocks = &code.blocks;
        code.map.retain(|_, group| {
            let is_same = !blocks[group.range()].iter().any(|block| is_changing(block.start, block.end));
            if !is_same {
                self.forgotten += group.range().len();
                group.range().for_each(|block| jit.invalidate(block));
            }
            is_same
        });
        code.disasm.retain(|key, _| !is_changing(key.vaddr, key.vaddr + 1)); // Icicle does not translate an instruction whose text changed
        look_again(vm);
        if self.forgotten > MOST_FORGOTTEN {
            self.forgotten = 0;
            self.ran.extend(vm.code.blocks.iter().map(|block| (block.start, block.end)));
            self.forget_all(vm);
            // Only this gives back the memory of what Icicle compiled. Nothing of that runs now.
            unsafe { vm.jit.reset() };
        }
    }

    pub fn forget_all(&self, vm: &mut Vm) {
        vm.code.flush_code();
        vm.jit.clear();
        look_again(vm);
    }

    pub fn ran(&self, vm: &Vm) -> impl Iterator<Item = Range<u64>> {
        self.ran.iter().map(|(start, end)| *start..*end).chain(vm.code.blocks.iter().map(|block| block.start..block.end))
    }
}

/// Icicle has to look for the code of the next instruction again.
fn look_again(vm: &mut Vm) {
    vm.cpu.block_id = u64::MAX;
    vm.cpu.block_offset = 0;
}
