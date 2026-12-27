//! What is needed to go back: some snapshots, and all the changes that the client made between them.
use std::rc::Rc;

use icicle_vm::Snapshot;

use crate::world::World;

/// A snapshot has a list of all the pages, so one for each change would need too much memory.
const CHANGES_PER_SNAPSHOT: usize = 1000;
/// Without one, each constructor that fails would run again all that the ones before it did.
const STEPS_PER_SNAPSHOT: u64 = 10_000;

#[derive(Clone)]
pub enum Change {
    Map { at: u64, size: u64, permissions: u8 },
    Write { at: u64, bytes: Rc<[u8]> },
    Register { number: usize, value: Rc<[u8]> },
}

type State = (Snapshot, World);

struct Moment {
    steps: u64,
    /// How many changes were made before it.
    changes: usize,
    state: Rc<State>,
}

/// Both lists are in the order of the steps.
#[derive(Default)]
pub struct History {
    moments: Vec<Moment>,
    /// Each one with the steps when it was made.
    changes: Vec<(u64, Change)>,
}

impl History {
    pub fn is_empty(&self) -> bool {
        self.moments.is_empty()
    }

    /// `steps`: how many ran until now.
    pub fn needs_snapshot(&self, steps: u64) -> bool {
        self.moments.last().is_none_or(|last| self.changes.len() - last.changes >= CHANGES_PER_SNAPSHOT || steps - last.steps >= STEPS_PER_SNAPSHOT)
    }

    pub fn add_snapshot(&mut self, steps: u64, state: State) {
        let changes = self.changes.partition_point(|(at, _)| *at <= steps);
        let index = self.moments.partition_point(|moment| moment.steps <= steps);
        self.moments.insert(index, Moment { steps, changes, state: Rc::new(state) });
    }

    pub fn add_change(&mut self, steps: u64, change: Change) {
        self.changes.push((steps, change));
    }

    /// Forgets what came after a step, because the program goes on from there in another way.
    pub fn forget_after(&mut self, steps: u64) {
        self.moments.retain(|moment| moment.steps <= steps);
        self.changes.truncate(self.changes.partition_point(|(at, _)| *at <= steps));
    }

    /// The last snapshot before or at a step, and the changes to make again to get there. None: nothing ran yet.
    pub fn way_to(&self, steps: u64) -> Option<(Rc<State>, Vec<(u64, Change)>)> {
        let moment = self.moments.iter().rfind(|moment| moment.steps <= steps)?;
        let end = self.changes.partition_point(|(at, _)| *at <= steps);
        Some((moment.state.clone(), self.changes[moment.changes..end].to_vec()))
    }
}
