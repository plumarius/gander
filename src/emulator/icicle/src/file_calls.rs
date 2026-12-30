//! What Linux answers when a program uses a file that it opened, or the terminal.
use std::rc::Rc;

use icicle_vm::cpu::Cpu;

use crate::{
    areas::permissions_of,
    files::{APPENDS, CLOSES_ON_EXEC, Kind},
    memory::{self, PAGE},
    refusal::{BAD_ADDRESS, BAD_ARGUMENT, BAD_DESCRIPTOR, CANNOT_SEEK, NO_ACCESS, NO_MEMORY, NOT_A_TERMINAL, Refusal, Result},
    system::START_OF_TIME,
    world::{Rules, World},
};

const TERMINAL_SETTINGS: u64 = 0x5401;
const TERMINAL_SIZE: u64 = 0x5413;
const ROWS_AND_COLUMNS: [u8; 8] = [24, 0, 80, 0, 0, 0, 0, 0];
/// `struct stat`.
const STAT_SIZE: usize = 144;
const TERMINAL_KIND: u64 = 0o020620;
/// A normal file that all can read, and nobody can run.
const FILE_KIND: u64 = 0o100644;
const BLOCK_SIZE: u64 = 4096;
/// The unit of the space that a file takes on a disk.
const DISK_PART: u64 = 512;

/// Of `struct iovec`: where some bytes are, and how many.
const PART_SIZE: u64 = 16;
const MOST_PARTS: u64 = 1024;
/// What `mmap` asks for.
const WRITE: u64 = 2;
const SHARED: u64 = 1;
const PRIVATE: u64 = 2;
pub const WITHOUT_FILE: u64 = 0x20;
pub const AT_AN_ADDRESS: u64 = 0x10_0010;
/// No program has memory from here on.
const END_OF_MEMORY: u64 = 1 << 47;

pub fn answer(rules: &Rules, world: &mut World, cpu: &mut Cpu, number: u64, [a, b, c, d, e, f]: [u64; 6]) -> Result<u64> {
    match number {
        0 => read(rules, world, cpu, a, &[(b, c)], None),
        19 => {
            let parts = parts_at(cpu, b, c)?;
            read(rules, world, cpu, a, &parts, None) // readv
        }
        17 => read(rules, world, cpu, a, &[(b, c)], Some(d)),          // pread64
        1 => write(world, cpu, a, &[(b, c)], None),
        20 => {
            let parts = parts_at(cpu, b, c)?;
            write(world, cpu, a, &parts, None) // writev
        }
        18 => write(world, cpu, a, &[(b, c)], Some(d)),          // pwrite64
        8 => seek(world, a, b as i64, c),
        3 => world.files.close(a).map(|()| 0),
        5 => describe(world, cpu, a, b),                      // fstat
        32 => world.files.duplicate(a, 0, false),             // dup
        33 if a == b => world.files.opened(a).map(|_| a),
        33 => world.files.duplicate_to(a, b, false),          // dup2
        292 if a == b || c & !CLOSES_ON_EXEC != 0 => Err(BAD_ARGUMENT),
        292 => world.files.duplicate_to(a, b, c != 0),        // dup3
        72 => control(world, a, b, c),                        // fcntl
        16 => control_terminal(world, cpu, a, b, c),          // ioctl
        77 => resize(world, a, b),                            // ftruncate
        74 | 75 => file_of(world, a, BAD_ARGUMENT).map(|_| 0), // fsync and fdatasync
        221 => file_of(world, a, CANNOT_SEEK).map(|_| 0),     // fadvise64
        9 => map(world, cpu, [b, c, d, e, f]),
        _ => Err(Refusal::Unknown),
    }
}

/// The file of a descriptor. `otherwise`: the error for a terminal.
fn file_of(world: &World, number: u64, otherwise: Refusal) -> Result<u64> {
    match world.files.opened(number)?.kind {
        Kind::File(file) => Ok(file),
        Kind::Input | Kind::Output => Err(otherwise),
    }
}

/// `at`: where to start, for the calls that do not use the position of the file.
fn read(rules: &Rules, world: &mut World, cpu: &mut Cpu, number: u64, parts: &[(u64, u64)], at: Option<u64>) -> Result<u64> {
    let opened = world.files.opened(number)?;
    if !opened.can_read() {
        return Err(BAD_DESCRIPTOR);
    }
    let (bytes, start) = match opened.kind {
        Kind::Input | Kind::Output if at.is_some() => return Err(CANNOT_SEEK),
        Kind::Input => (rules.input.clone().ok_or(Refusal::Unknown)?, opened.position),
        Kind::Output => return Err(Refusal::Unknown),
        Kind::File(file) => (world.files.bytes(file), at.unwrap_or(opened.position)),
    };
    if (start as i64) < 0 {
        return Err(BAD_ARGUMENT);
    }
    let mut left = &bytes[bytes.len().min(start as usize)..];
    let all = left.len();
    for (to, size) in check(parts)? {
        let (now, later) = left.split_at(left.len().min(*size as usize));
        world.write(cpu, *to, now)?;
        left = later;
    }
    let done = (all - left.len()) as u64;
    if at.is_none() {
        world.files.move_to(number, start + done)?;
    }
    Ok(done)
}

fn write(world: &mut World, cpu: &mut Cpu, number: u64, parts: &[(u64, u64)], at: Option<u64>) -> Result<u64> {
    let opened = world.files.opened(number)?;
    if !opened.can_write() {
        return Err(BAD_DESCRIPTOR);
    }
    let mut bytes = vec![];
    for (from, size) in check(parts)? {
        bytes.extend(memory::read(cpu, *from, *size)?);
    }
    match opened.kind {
        Kind::Input | Kind::Output if at.is_some() => return Err(CANNOT_SEEK),
        Kind::Input => return Err(Refusal::Unknown),
        Kind::Output => Rc::make_mut(&mut world.output).extend(&bytes),
        Kind::File(_) if at.is_some_and(|at| (at as i64) < 0) => return Err(BAD_ARGUMENT),
        Kind::File(_) if bytes.is_empty() => {}
        Kind::File(file) => {
            let start = if opened.flags & APPENDS != 0 { world.files.bytes(file).len() as u64 } else { at.unwrap_or(opened.position) };
            world.files.write(file, start, &bytes)?;
            if at.is_none() {
                world.files.move_to(number, start + bytes.len() as u64)?;
            }
        }
    }
    Ok(bytes.len() as u64)
}

fn parts_at(cpu: &mut Cpu, at: u64, count: u64) -> Result<Vec<(u64, u64)>> {
    if count > MOST_PARTS {
        return Err(BAD_ARGUMENT);
    }
    (0..count).map(|i| Ok((memory::read_word(cpu, at + i * PART_SIZE)?, memory::read_word(cpu, at + i * PART_SIZE + 8)?))).collect()
}

/// A size such as -1 is an error, also when the file has only some bytes.
fn check(parts: &[(u64, u64)]) -> Result<&[(u64, u64)]> {
    let is_possible = |(at, size): &(u64, u64)| at.checked_add(*size).is_some_and(|end| end <= END_OF_MEMORY);
    if parts.iter().all(is_possible) { Ok(parts) } else { Err(BAD_ADDRESS) }
}

fn resize(world: &mut World, number: u64, size: u64) -> Result<u64> {
    let file = file_of(world, number, BAD_ARGUMENT)?;
    if !world.files.opened(number)?.can_write() || (size as i64) < 0 {
        return Err(BAD_ARGUMENT);
    }
    world.files.resize(file, size).map(|()| 0)
}

fn seek(world: &mut World, number: u64, distance: i64, from: u64) -> Result<u64> {
    let file = file_of(world, number, CANNOT_SEEK)?;
    let start = match from {
        0 => 0,
        1 => world.files.opened(number)?.position,
        2 => world.files.bytes(file).len() as u64,
        3 | 4 => return Err(Refusal::Unknown), // the next bytes, or the next hole
        _ => return Err(BAD_ARGUMENT),
    };
    let to = (start as i64).checked_add(distance).filter(|to| *to >= 0).ok_or(BAD_ARGUMENT)? as u64;
    world.files.move_to(number, to)?;
    Ok(to)
}

pub fn describe(world: &mut World, cpu: &mut Cpu, number: u64, to: u64) -> Result<u64> {
    let kind = world.files.opened(number)?.kind;
    write_description(world, cpu, kind, to)
}

/// `struct stat`, by the places of its members.
pub fn write_description(world: &mut World, cpu: &mut Cpu, kind: Kind, to: u64) -> Result<u64> {
    let mut about = [0; STAT_SIZE];
    let mut tell = |at: usize, value: u64| about[at..at + 8].copy_from_slice(&value.to_le_bytes());
    match kind {
        Kind::Input => tell(24, TERMINAL_KIND),
        Kind::Output => {
            tell(24, TERMINAL_KIND);
            tell(56, 1); // How many bytes to write at once. With one, glibc keeps no text that the function printed without the end of the line
        }
        Kind::File(file) => {
            let size = world.files.bytes(file).len() as u64;
            let names = world.files.count_names(file);
            // Of these, the times are for reading, writing and changing it. The number of the file is only for this file.
            for (at, value) in [(0, 1), (8, file), (16, names), (24, FILE_KIND), (48, size), (56, BLOCK_SIZE), (64, size.div_ceil(BLOCK_SIZE) * BLOCK_SIZE / DISK_PART), (72, START_OF_TIME), (88, START_OF_TIME), (104, START_OF_TIME)] {
                tell(at, value);
            }
        }
    }
    world.write(cpu, to, &about)?;
    Ok(0)
}

fn control(world: &mut World, number: u64, what: u64, value: u64) -> Result<u64> {
    let files = &mut world.files;
    match what {
        0 => files.duplicate(number, value, false),
        1030 => files.duplicate(number, value, true),
        1 => files.closes_on_exec(number).map(u64::from),
        2 => files.set_closes_on_exec(number, value & 1 != 0).map(|()| 0),
        3 => files.opened(number).map(|opened| opened.flags),
        4 => files.set_flags(number, value).map(|()| 0),
        _ => Err(Refusal::Unknown),
    }
}

fn control_terminal(world: &mut World, cpu: &mut Cpu, number: u64, what: u64, to: u64) -> Result<u64> {
    let is_file = matches!(world.files.opened(number)?.kind, Kind::File(_));
    match what {
        TERMINAL_SETTINGS | TERMINAL_SIZE if is_file => Err(NOT_A_TERMINAL),
        _ if is_file => Err(Refusal::Unknown),
        TERMINAL_SETTINGS => Ok(0),
        TERMINAL_SIZE => {
            world.write(cpu, to, &ROWS_AND_COLUMNS)?;
            Ok(0)
        }
        _ => Err(NOT_A_TERMINAL),
    }
}

/// `mmap` of a file, when what the program writes there does not go to the file.
fn map(world: &mut World, cpu: &mut Cpu, [size, access, flags, number, from]: [u64; 5]) -> Result<u64> {
    if flags & (WITHOUT_FILE | AT_AN_ADDRESS) != 0 {
        return Err(Refusal::Unknown);
    }
    let file = file_of(world, number, Refusal::Unknown)?;
    let opened = world.files.opened(number)?;
    match flags & (SHARED | PRIVATE) {
        _ if size == 0 || !from.is_multiple_of(PAGE) => return Err(BAD_ARGUMENT),
        _ if !opened.can_read() => return Err(NO_ACCESS),
        PRIVATE => {}
        SHARED if opened.can_write() => return Err(Refusal::Unknown),
        SHARED if access & WRITE != 0 => return Err(NO_ACCESS),
        SHARED => {}
        _ => return Err(Refusal::Unknown),
    }
    let size = size.checked_next_multiple_of(PAGE).ok_or(NO_MEMORY)?;
    let bytes = world.files.bytes(file);
    let bytes = &bytes[bytes.len().min(from as usize)..];
    let bytes = &bytes[..bytes.len().min(size as usize)];
    let at = world.map(cpu, size, access, bytes)?;
    // The last page of the file has zeros after its end, and there are no pages after that one.
    world.protect(cpu, at + (bytes.len() as u64).next_multiple_of(PAGE), at + size, permissions_of(0));
    Ok(at)
}
