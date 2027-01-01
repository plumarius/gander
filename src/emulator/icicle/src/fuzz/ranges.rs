//! The comparisons before a branch that looks at two flags, such as `ja`, `jbe` and `jle`. Icicle does not see them.
use std::{cell::RefCell, collections::HashMap, rc::Rc};

use icicle_vm::{CodeInjector, Vm, cpu::{BlockGroup, Cpu, lifter::{BlockExit, BlockTable}}};
use pcode::{Inputs, Op, Value};

/// How many times of each place to keep. A loop can run it a million times.
const MAX_TIMES: usize = 32;

/// A comparison in the code, and the two numbers each time that it ran.
pub struct Range { pub size: usize, pub times: Vec<[u128; 2]> }

pub type Ranges = Rc<RefCell<Vec<Range>>>;

/// It goes after the injector of Icicle, to add only what that one left out.
pub fn watch(vm: &mut Vm) -> Ranges {
    let ranges = Ranges::default();
    let found = ranges.clone();
    let hook = vm.cpu.add_hook(move |cpu: &mut Cpu, _: u64| {
        let times = &mut found.borrow_mut()[cpu.args[0] as usize].times;
        if times.len() < MAX_TIMES {
            times.push([cpu.args[1], cpu.args[2]]);
        }
    });
    vm.add_injector(Injector { hook, ranges: ranges.clone(), places: HashMap::new() });
    ranges
}

struct Injector {
    hook: pcode::HookId,
    ranges: Ranges,
    /// Which range each block has, by the address of the block: when the program changes its code, its blocks come here again.
    places: HashMap<(u64, usize), usize>,
}

impl CodeInjector for Injector {
    fn inject(&mut self, _: &mut Cpu, group: &BlockGroup, code: &mut BlockTable) {
        for (part, id) in group.range().enumerate() {
            let block = &mut code.blocks[id];
            let instructions = &mut block.pcode.instructions;
            let is_branch = matches!(block.exit, BlockExit::Branch { cond: Value::Var(_), .. });
            if !is_branch || instructions.iter().any(|one| matches!(one.op, Op::Arg(_))) {
                continue;
            }
            // `cmp` and `sub` of x86 work out the overflow flag with it, from the two numbers.
            let Some(at) = instructions.iter().rposition(|one| matches!(one.op, Op::IntSignedBorrow)) else { continue };
            let [a, b] = instructions[at].inputs.get();
            // After something else wrote that flag, such as `test`, the branch is not about these numbers.
            if a.const_eq(0) || b.const_eq(0) || instructions[at + 1..].iter().any(|one| one.output == instructions[at].output) {
                continue;
            }
            let mut ranges = self.ranges.borrow_mut();
            let place = *self.places.entry((group.start, part)).or_insert(ranges.len());
            let range = Range { size: a.size().into(), times: Vec::new() };
            if place == ranges.len() {
                ranges.push(range);
            } else {
                ranges[place] = range;
            }
            let call = [(Op::Arg(0), Inputs::one(place as u64)).into(), (Op::Arg(1), Inputs::one(a)).into(), (Op::Arg(2), Inputs::one(b)).into(), Op::Hook(self.hook).into()];
            instructions.splice(at..at, call);
            code.modified.insert(id);
        }
    }
}
