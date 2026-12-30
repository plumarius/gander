//! The memory of the program, apart from the blocks of `malloc`: where each part is, and what the program can do with it.
//! Icicle knows that too, but it says that the program cannot write code that already ran, and not which bytes nobody asked for.
use std::{collections::BTreeMap, rc::Rc};

use icicle_vm::cpu::mem::perm;

use crate::memory::PAGE;

/// Bytes that the program got at once, or a part of them after it changed what it can do with the others.
#[derive(Clone, Copy, PartialEq)]
pub struct Area {
    pub start: u64,
    /// After its last byte.
    pub end: u64,
    /// Where the bytes start that the program got at once, and what it could do with them.
    pub origin: u64,
    pub first_permissions: u8,
    pub permissions: u8,
}

impl Area {
    fn first_page(&self) -> u64 {
        self.start & !(PAGE - 1)
    }

    fn end_of_pages(&self) -> u64 {
        self.end.next_multiple_of(PAGE)
    }
}

/// They are in order, by their start. A copy costs nothing until it changes.
#[derive(Clone, Default)]
pub struct Areas(Rc<BTreeMap<u64, Area>>);

impl Areas {
    pub fn add(&mut self, start: u64, size: u64, permissions: u8) {
        Rc::make_mut(&mut self.0).insert(start, Area { start, end: start + size, origin: start, first_permissions: permissions, permissions });
    }

    pub fn has(&self, origin: u64) -> bool {
        self.0.contains_key(&origin)
    }

    pub fn all(&self) -> impl Iterator<Item = &Area> {
        self.0.values()
    }

    /// Takes away some bytes, which can be a part of what the program got at once.
    pub fn cut(&mut self, start: u64, end: u64) {
        self.change(start, end, 0);
        Rc::make_mut(&mut self.0).retain(|_, area| area.permissions != 0);
    }

    /// Takes away all that the program got with this address.
    pub fn remove(&mut self, origin: u64) {
        Rc::make_mut(&mut self.0).retain(|_, area| area.origin != origin);
    }

    /// The one with an address, or with other bytes of its page.
    pub fn at(&self, at: u64) -> Option<Area> {
        let page = at & !(PAGE - 1);
        self.0.range(..page + PAGE).next_back().map(|(_, area)| *area).filter(|area| area.end_of_pages() > page)
    }

    /// Where the next one starts after an address that is in none.
    pub fn next_after(&self, at: u64) -> Option<u64> {
        self.0.range(at..).next().map(|(_, area)| area.first_page())
    }

    /// Those with bytes in some pages, and only these bytes of them.
    pub fn within(&self, start: u64, end: u64) -> Vec<Area> {
        let before = self.0.range(..start).next_back().into_iter();
        before.chain(self.0.range(start..end)).map(|(_, area)| Area { start: area.start.max(start), end: area.end.min(end), ..*area }).filter(|area| area.start < area.end).collect()
    }

    /// The program can now do something else with some pages.
    pub fn change(&mut self, start: u64, end: u64, permissions: u8) {
        for part in self.within(start, end) {
            let all = Rc::make_mut(&mut self.0);
            let (_, whole) = all.range(..=part.start).next_back().map(|(at, area)| (*at, *area)).expect("the part is of an area");
            for area in [Area { end: part.start, ..whole }, Area { permissions, ..part }, Area { start: part.end, ..whole }] {
                if area.start < area.end {
                    all.insert(area.start, area);
                }
            }
        }
        self.join(start, end);
    }

    /// Neighbours that are the same again are one.
    fn join(&mut self, start: u64, end: u64) {
        let all = Rc::make_mut(&mut self.0);
        let first = all.range(..start).next_back().map_or(start, |(at, _)| *at);
        let near: Vec<_> = all.range(first..=end).map(|(_, area)| *area).collect();
        let mut last: Option<Area> = None;
        for area in near {
            match &mut last {
                Some(last) if last.end == area.start && last.origin == area.origin && last.permissions == area.permissions => {
                    last.end = area.end;
                    all.remove(&area.start);
                    all.insert(last.start, *last);
                }
                _ => last = Some(area),
            }
        }
    }
}

/// What our libc asks for when a program for Windows has only the addresses, and no memory there yet.
const RESERVED: u64 = 0x10;

/// What `mmap` and `mprotect` ask for, for Icicle. A processor can read what it can write or run.
pub fn permissions_of(asked: u64) -> u8 {
    if asked & RESERVED != 0 {
        return perm::MAP;
    }
    let bits = [(1, perm::READ), (2, perm::READ | perm::WRITE), (4, perm::READ | perm::EXEC)];
    bits.iter().filter(|(bit, _)| asked & bit != 0).fold(perm::MAP | perm::INIT, |all, (_, bits)| all | bits)
}

/// The same for the program.
pub fn bits_of(permissions: u8) -> u64 {
    let bits: u64 = [(perm::READ, 1), (perm::WRITE, 2), (perm::EXEC, 4)].iter().filter(|(bit, _)| permissions & bit != 0).map(|(_, bit)| bit).sum();
    if permissions & perm::INIT == 0 { RESERVED } else { bits }
}
