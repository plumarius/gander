//! What the program compares, to find which bytes of the input it wants to be different.
//! The idea is of Redqueen: a value that is in the input and in a comparison often comes from there, so write the other side in its place.
use std::{alloc::Layout, cell::UnsafeCell, collections::HashMap};

use icicle_fuzzing::cmplog::{CmpAttr, CmpLogBuilder, CmpMap};
use icicle_vm::Vm;

use super::ranges::{self, Ranges};

/// How many places of the input can have the same value. More say nothing.
const MAX_PLACES: usize = 8;

/// The two sides of a comparison of numbers.
#[derive(Clone, Copy)]
struct Numbers { size: usize, sides: [u128; 2], is_equality: bool }

/// Everything that a run compared. The numbers have the place in the code, and how many times it ran before.
pub struct Compared {
    numbers: HashMap<(usize, usize), Numbers>,
    /// Of functions such as `memcmp`, in their order.
    texts: Vec<[Vec<u8>; 2]>,
}

pub struct Comparisons {
    /// The code of the program writes it. It has 64 MB, so it cannot be on the stack.
    map: &'static UnsafeCell<CmpMap>,
    ranges: Ranges,
}

impl Comparisons {
    pub fn new(vm: &mut Vm) -> Self {
        // Safety: zeros are a good `CmpMap`, and an `UnsafeCell` is like what it has.
        let map: &'static UnsafeCell<CmpMap> = unsafe { &*std::alloc::alloc_zeroed(Layout::new::<CmpMap>()).cast() };
        CmpLogBuilder::new().finish(vm, map);
        Self { map, ranges: ranges::watch(vm) }
    }

    pub fn clear(&mut self) {
        // Safety: no code of the program runs now.
        unsafe { &mut *self.map.get() }.headers.fill(Default::default());
        self.ranges.borrow_mut().iter_mut().for_each(|range| range.times.clear());
    }

    /// `texts`: what the simulated functions compared.
    pub fn take(&mut self, texts: Vec<[Vec<u8>; 2]>) -> Compared {
        // Safety: no code of the program runs now.
        let map = unsafe { &*self.map.get() };
        let numbers = map.entries().map(|(place, found)| (place, Numbers { size: found.size.min(16), sides: [found.v0, found.v1], is_equality: found.kind == CmpAttr::IS_EQUAL || found.kind == CmpAttr::NOT_EQUAL }));
        let ranges = self.ranges.borrow();
        let ranges = ranges.iter().enumerate().flat_map(|(i, range)| {
            range.times.iter().enumerate().map(move |(time, sides)| ((map.headers.len() + i, time), Numbers { size: range.size, sides: *sides, is_equality: false }))
        });
        Compared { numbers: numbers.chain(ranges).collect(), texts }
    }
}

/// One change of an input: these bytes in the place of so many others.
#[derive(PartialEq, Eq, PartialOrd, Ord, Clone)]
pub struct Replacement { pub at: usize, pub size: usize, pub bytes: Vec<u8> }

/// The changes that can make a comparison have another result. `colored`: another input that runs the same code, with other bytes where it can.
/// A value is only of a place when both runs have it there, which leaves out most of the ones that are equal by chance.
pub fn replacements(input: &[u8], of_input: &Compared, colored: &[u8], of_colored: &Compared) -> Vec<Replacement> {
    let mut found = Vec::new();
    for (place, numbers) in &of_input.numbers {
        let other = of_colored.numbers.get(place).unwrap_or(numbers);
        for side in 0..2 {
            let (from, to, now) = (numbers.sides[side], numbers.sides[1 - side], other.sides[side]);
            if from == to && numbers.is_equality {
                continue;
            }
            let wanted = if numbers.is_equality { vec![to] } else { vec![to, to.wrapping_add(1), to.wrapping_sub(1)] };
            for write in encodings(numbers.size) {
                let (Some(from), Some(now)) = (write(from), write(now)) else { continue };
                let places = find(input, &from, colored, &now);
                for bytes in wanted.iter().filter_map(|to| write(*to)).filter(|bytes| *bytes != from) {
                    found.extend(places.iter().map(|at| Replacement { at: *at, size: from.len(), bytes: bytes.clone() }));
                }
            }
        }
    }
    found.extend(after_a_sum(input, of_input, colored, of_colored));
    for (i, texts) in of_input.texts.iter().enumerate() {
        let other = of_colored.texts.get(i).unwrap_or(texts);
        for side in 0..2 {
            let (from, to) = (&texts[side], &texts[1 - side]);
            if from == to || from.is_empty() {
                continue;
            }
            for at in find(input, from, colored, &other[side]) {
                found.push(Replacement { at, size: from.len(), bytes: to.clone() });
                found.push(Replacement { at, size: to.len().min(input.len() - at), bytes: to.clone() });
            }
        }
    }
    found.sort();
    found.dedup();
    found
}

/// What the program compares can be a number of the input after a sum or a xor, such as `(x ^ key) == 7`, so the input does not have it.
/// It comes from a place when both change in the same way from one run to the other.
fn after_a_sum(input: &[u8], of_input: &Compared, colored: &[u8], of_colored: &Compared) -> Vec<Replacement> {
    let mut found = Vec::new();
    for size in [8, 4, 2] {
        let cut = |value: u128| value as u64 & (u64::MAX >> (64 - 8 * size));
        let mut waiting: HashMap<(Operation, u64), Vec<Waiting>> = HashMap::new();
        for (place, numbers) in of_input.numbers.iter().filter(|(_, numbers)| numbers.size >= size) {
            let Some(other) = of_colored.numbers.get(place) else { continue };
            for side in 0..2 {
                let (from, to, now) = (cut(numbers.sides[side]), cut(numbers.sides[1 - side]), cut(other.sides[side]));
                if from != to && from != now {
                    for operation in [Operation::Sum, Operation::Xor] {
                        waiting.entry((operation, cut(operation.undo(from, now).into()))).or_default().push(Waiting { from, to, places: MAX_PLACES });
                    }
                }
            }
        }
        for (at, (here, there)) in input.windows(size).zip(colored.windows(size)).enumerate().filter(|(_, (here, there))| here != there) {
            for is_big in [false, true] {
                let [here, there] = [here, there].map(|bytes| number(bytes, is_big));
                for operation in [Operation::Sum, Operation::Xor] {
                    let Some(all) = waiting.get_mut(&(operation, cut(operation.undo(here, there).into()))) else { continue };
                    for one in all.iter_mut().filter(|one| one.from != here) {
                        one.places -= 1;
                        let wanted = match operation {
                            Operation::Sum => here.wrapping_add(one.to).wrapping_sub(one.from),
                            Operation::Xor => here ^ one.to ^ one.from,
                        };
                        let mut bytes = wanted.to_le_bytes()[..size].to_vec();
                        if is_big {
                            bytes.reverse();
                        }
                        found.push(Replacement { at, size, bytes });
                    }
                    all.retain(|one| one.places > 0);
                }
            }
        }
    }
    found
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Operation { Sum, Xor }

impl Operation {
    /// What takes one number to the other.
    fn undo(self, a: u64, b: u64) -> u64 {
        match self {
            Self::Sum => a.wrapping_sub(b),
            Self::Xor => a ^ b,
        }
    }
}

/// A comparison that looks for where its number comes from. `places`: how many more it can take.
struct Waiting { from: u64, to: u64, places: usize }

fn number(bytes: &[u8], is_big: bool) -> u64 {
    let add = |value, byte: &u8| value << 8 | u64::from(*byte);
    if is_big { bytes.iter().fold(0, add) } else { bytes.iter().rev().fold(0, add) }
}

/// The values and the texts that the program compares with, which can be good in other places too.
pub fn words(compared: &Compared) -> impl Iterator<Item = Vec<u8>> {
    let numbers = compared.numbers.values().filter(|numbers| numbers.size > 1).flat_map(|numbers| numbers.sides.map(|side| side.to_le_bytes()[..numbers.size].to_vec()));
    numbers.chain(compared.texts.iter().flatten().cloned()).filter(|word| word.len() > 1 && word.iter().any(|byte| *byte != 0 && *byte != 0xff))
}

type Encoding = Box<dyn Fn(u128) -> Option<Vec<u8>>>;

/// How the input can have a number. The program can have made it larger after it read it, with zeros or with its sign.
fn encodings(size: usize) -> Vec<Encoding> {
    let mut all: Vec<Encoding> = Vec::new();
    for small in [16, 8, 4, 2, 1].into_iter().filter(|small| *small <= size) {
        let cut = move |value: u128| {
            let bytes = value.to_le_bytes();
            let rest = &bytes[small..size];
            let sign = if bytes[small - 1] & 0x80 == 0 { 0 } else { 0xff };
            (rest.iter().all(|byte| *byte == 0) || rest.iter().all(|byte| *byte == sign)).then(|| bytes[..small].to_vec())
        };
        all.push(Box::new(cut));
        if small > 1 {
            all.push(Box::new(move |value| cut(value).map(|bytes| bytes.into_iter().rev().collect())));
        }
    }
    if size <= 8 {
        let shift = 128 - 8 * size as u32;
        all.push(Box::new(move |value| Some(((value << shift) as i128 >> shift).to_string().into_bytes())));
    }
    all
}

/// Where the input has some bytes and the colored one has others.
fn find(input: &[u8], bytes: &[u8], colored: &[u8], now: &[u8]) -> Vec<usize> {
    let is_same_size = input.len() == colored.len() && bytes.len() == now.len();
    let places = input.windows(bytes.len()).enumerate().filter(|(at, window)| *window == bytes && (!is_same_size || colored[*at..].starts_with(now)));
    places.map(|(at, _)| at).take(MAX_PLACES).collect()
}
