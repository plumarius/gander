//! What some functions of libc do. gander does them itself because then the program stops at the exact byte that is wrong.
use icicle_vm::cpu::Cpu;

use crate::{areas::bits_of, heap::{ALIGNMENT, DATA}, memory::{self, Fault}, world::World};

type Result = std::result::Result<u64, Fault>;
/// The arguments are those of the first registers.
type Simulation = fn(&mut World, &mut Cpu, [u64; 3]) -> Result;

/// The error that Linux gives, ENOMEM.
const NO_MEMORY: u64 = 12;
const NO_LIMIT: u64 = u64::MAX;
/// No program has an address from here on.
const END: u64 = 0x7fff_ffff_0000;
/// How much of each side a fuzzer sees.
const LONGEST_COMPARED: u64 = 64;

const SIMULATIONS: [(&str, Simulation); 36] = [
    ("memcpy", copy),
    ("memmove", copy),
    ("mempcpy", |world, cpu, args| Ok(copy(world, cpu, args)? + args[2])),
    ("memset", |world, cpu, [to, byte, size]| world.fill(cpu, to, byte as u8, size).map(|()| to)),
    ("memcmp", |world, cpu, [a, b, size]| compare(world, cpu, a, b, size, false)),
    ("bcmp", |world, cpu, [a, b, size]| compare(world, cpu, a, b, size, false)),
    ("memchr", |_, cpu, [at, byte, size]| find(cpu, at, size, |found| found == byte as u8)),
    ("strlen", |_, cpu, [at, ..]| Ok(memory::read_text(cpu, at, NO_LIMIT)?.len() as u64)),
    ("strnlen", |_, cpu, [at, limit, _]| Ok(memory::read_text(cpu, at, limit)?.len() as u64)),
    ("strcmp", |world, cpu, [a, b, _]| compare(world, cpu, a, b, NO_LIMIT, true)),
    ("strncmp", |world, cpu, [a, b, limit]| compare(world, cpu, a, b, limit, true)),
    ("strcpy", |world, cpu, [to, from, _]| copy_text(world, cpu, to, from, NO_LIMIT).map(|_| to)),
    ("stpcpy", |world, cpu, [to, from, _]| Ok(to + copy_text(world, cpu, to, from, NO_LIMIT)?)),
    ("strncpy", |world, cpu, [to, from, size]| {
        let text = memory::read_text(cpu, from, size)?;
        world.write(cpu, to, &text)?;
        world.fill(cpu, to + text.len() as u64, 0, size - text.len() as u64).map(|()| to)
    }),
    ("strcat", |world, cpu, [to, from, _]| append(world, cpu, to, from, NO_LIMIT)),
    ("strncat", |world, cpu, [to, from, limit]| append(world, cpu, to, from, limit)),
    ("strchr", |_, cpu, [at, byte, _]| {
        let found = find(cpu, at, NO_LIMIT, |found| found == byte as u8 || found == 0)?;
        Ok(if memory::read_byte(cpu, found)? == byte as u8 { found } else { 0 })
    }),
    ("strrchr", |_, cpu, [at, byte, _]| {
        let mut text = memory::read_text(cpu, at, NO_LIMIT)?;
        text.push(0);
        Ok(text.iter().rposition(|found| *found == byte as u8).map_or(0, |i| at + i as u64))
    }),
    ("strdup", |world, cpu, [at, ..]| duplicate(world, cpu, at, NO_LIMIT)),
    ("strndup", |world, cpu, [at, limit, _]| duplicate(world, cpu, at, limit)),
    ("malloc", allocate),
    ("_Znwm", allocate), // new
    ("_Znam", allocate),
    ("calloc", |world, cpu, [count, size, _]| Ok(count.checked_mul(size).map_or(0, |size| world.heap.allocate(cpu, size, ALIGNMENT)))),
    ("memalign", |world, cpu, [alignment, size, _]| Ok(world.heap.allocate(cpu, size, alignment))),
    ("aligned_alloc", |world, cpu, [alignment, size, _]| Ok(world.heap.allocate(cpu, size, alignment))),
    ("posix_memalign", |world, cpu, [to, alignment, size]| {
        let at = world.heap.allocate(cpu, size, alignment);
        if at == 0 { Ok(NO_MEMORY) } else { world.write(cpu, to, &at.to_le_bytes()).map(|()| 0) }
    }),
    ("realloc", |world, cpu, [old, size, _]| {
        if old == 0 {
            return Ok(world.heap.allocate(cpu, size, ALIGNMENT));
        }
        let before = world.heap.size_of(old)?;
        let at = world.heap.allocate(cpu, size, ALIGNMENT);
        if at != 0 {
            copy(world, cpu, [at, old, before.min(size)])?;
            world.free(cpu, old)?;
        }
        Ok(at)
    }),
    ("free", free),
    ("_ZdlPv", free), // delete
    ("_ZdaPv", free),
    ("_ZdlPvm", free),
    ("_ZdaPvm", free),
    // It gets where to find the image of the variable, and the offset in its variables. gander writes where the variables of an image start, and a linker writes 1 for the program.
    ("__tls_get_addr", |world, cpu, [at, ..]| {
        let image = memory::read_word(cpu, at)?;
        let start = if image == 1 { world.thread_start } else { image };
        Ok(start.wrapping_add(memory::read_word(cpu, at + 8)?))
    }),
    ("memory_at", tell_memory),
    ("malloc_usable_size", |world, _, [at, ..]| if at == 0 { Ok(0) } else { world.heap.size_of(at) }),
];
/// The ones that also get the size of the memory, after the other arguments, and stop the program when it is too small.
const CHECKED: [(&str, &str); 5] = [
    ("__memcpy_chk", "memcpy"), ("__memmove_chk", "memmove"), ("__mempcpy_chk", "mempcpy"), ("__memset_chk", "memset"), ("__strncpy_chk", "strncpy"),
];

/// A function of libc that gander does itself.
#[derive(Clone, Copy)]
pub struct Function {
    is_checked: bool,
    simulation: Simulation,
}

impl Function {
    pub fn named(name: &str) -> Option<Self> {
        let checked = CHECKED.iter().find(|(known, _)| *known == name).map(|(_, same)| *same);
        let (_, simulation) = SIMULATIONS.iter().find(|(known, _)| *known == checked.unwrap_or(name))?;
        Some(Self { is_checked: checked.is_some(), simulation: *simulation })
    }

    /// None: the size is too small, which the program has to say in its own way.
    pub fn run(self, world: &mut World, cpu: &mut Cpu, [a, b, c, limit]: [u64; 4]) -> Option<Result> {
        (!self.is_checked || c <= limit).then(|| (self.simulation)(world, cpu, [a, b, c]))
    }
}

/// `struct memory` of our libc: what the program has at an address. It gets the bits of `mmap`. 0: there is nothing, and the end is where the next memory starts.
fn tell_memory(world: &mut World, cpu: &mut Cpu, [at, to, _]: [u64; 3]) -> Result {
    let page = at & !(memory::PAGE - 1);
    let area = world.areas.at(at);
    let block = world.heap.used_within(page, END).next();
    let is_heap = area.is_none() && block.as_ref().is_some_and(|block| block.start < page + memory::PAGE);
    let told = match area {
        Some(area) => [area.origin, area.start, area.end, bits_of(area.permissions), bits_of(area.first_permissions)],
        None if is_heap => [page, page, page + memory::PAGE, bits_of(DATA), bits_of(DATA)],
        None => {
            let next = [world.areas.next_after(at), block.map(|block| block.start & !(memory::PAGE - 1))];
            [0, page, next.into_iter().flatten().min().unwrap_or(END), 0, 0]
        }
    };
    let bytes: Vec<u8> = told.iter().flat_map(|word| word.to_le_bytes()).collect();
    world.write(cpu, to, &bytes)?;
    Ok(u64::from(area.is_some() || is_heap))
}

fn copy(world: &mut World, cpu: &mut Cpu, [to, from, size]: [u64; 3]) -> Result {
    if to > from && to - from < size {
        // The end of what it reads would change before it gets there.
        let bytes = memory::read(cpu, from, size)?;
        world.write(cpu, to, &bytes)?;
        return Ok(to);
    }
    let mut done = 0;
    while done < size {
        let count = (size - done).min(memory::PAGE);
        let bytes = memory::read(cpu, from.wrapping_add(done), count)?;
        world.write(cpu, to.wrapping_add(done), &bytes)?;
        done += count;
    }
    Ok(to)
}

/// Looks at no byte after the first difference. `is_text`: also at none after a zero.
fn compare(world: &mut World, cpu: &mut Cpu, a: u64, b: u64, size: u64, is_text: bool) -> Result {
    if world.keeps_compared {
        let sides = [a, b].map(|at| start_of(cpu, at, size, is_text));
        world.compared.push(sides);
    }
    for i in 0..size {
        let (first, second) = (memory::read_byte(cpu, a.wrapping_add(i))?, memory::read_byte(cpu, b.wrapping_add(i))?);
        if first != second {
            return Ok((i64::from(first) - i64::from(second)) as u64); // many programs print it
        }
        if is_text && first == 0 {
            break;
        }
    }
    Ok(0)
}

/// The first bytes that are there.
fn start_of(cpu: &mut Cpu, at: u64, size: u64, is_text: bool) -> Vec<u8> {
    (0..size.min(LONGEST_COMPARED)).map_while(|i| memory::read_byte(cpu, at.wrapping_add(i)).ok()).take_while(|byte| !is_text || *byte != 0).collect()
}

/// 0: no byte is the one.
fn find(cpu: &mut Cpu, at: u64, size: u64, is_it: impl Fn(u8) -> bool) -> Result {
    for i in 0..size {
        if is_it(memory::read_byte(cpu, at.wrapping_add(i))?) {
            return Ok(at.wrapping_add(i));
        }
    }
    Ok(0)
}

/// Gives the size of the text.
fn copy_text(world: &mut World, cpu: &mut Cpu, to: u64, from: u64, limit: u64) -> Result {
    let mut text = memory::read_text(cpu, from, limit)?;
    text.push(0);
    world.write(cpu, to, &text)?;
    Ok(text.len() as u64 - 1)
}

fn append(world: &mut World, cpu: &mut Cpu, to: u64, from: u64, limit: u64) -> Result {
    let size = memory::read_text(cpu, to, NO_LIMIT)?.len() as u64;
    copy_text(world, cpu, to + size, from, limit).map(|_| to)
}

fn duplicate(world: &mut World, cpu: &mut Cpu, from: u64, limit: u64) -> Result {
    let mut text = memory::read_text(cpu, from, limit)?;
    text.push(0);
    let at = world.heap.allocate(cpu, text.len() as u64, ALIGNMENT);
    if at != 0 {
        world.write(cpu, at, &text)?;
    }
    Ok(at)
}

fn allocate(world: &mut World, cpu: &mut Cpu, [size, ..]: [u64; 3]) -> Result {
    Ok(world.heap.allocate(cpu, size, ALIGNMENT))
}

fn free(world: &mut World, cpu: &mut Cpu, [at, ..]: [u64; 3]) -> Result {
    if at == 0 { Ok(0) } else { world.free(cpu, at).map(|()| 0) }
}
