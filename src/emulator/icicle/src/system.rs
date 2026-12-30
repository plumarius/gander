//! What Linux answers to a program, when that does not need a system: its files are only a terminal.
use std::rc::Rc;

use icicle_vm::cpu::Cpu;

use crate::{areas::permissions_of, memory::{self, Fault}, registers, world::{Rules, World}};

/// The errors that Linux gives, as negative numbers.
const NOT_FOUND: i64 = -2;
const NO_MEMORY: i64 = -12;
const BAD_ADDRESS: i64 = -14;
const BAD_ARGUMENT: i64 = -22;
const NOT_FOR_TERMINALS: i64 = -25;
const CANNOT_SEEK: i64 = -29;
const UNKNOWN_CALL: i64 = -38;

/// The input, the output and the errors are a terminal, so the program writes its text at once.
const LAST_TERMINAL: u64 = 2;
const INPUT: u64 = 0;

const TERMINAL_SETTINGS: u64 = 0x5401;
const TERMINAL_SIZE: u64 = 0x5413;
const ROWS_AND_COLUMNS: [u8; 8] = [24, 0, 80, 0, 0, 0, 0, 0];
/// `struct stat` has the kind of the file, and who can use it, at the byte 24.
const STAT_SIZE: usize = 144;
const KIND: usize = 24;
const TERMINAL_KIND: u32 = 0o020620;
/// How many bytes to write at once. With one, glibc keeps no text that the function printed without the end of the line.
const BLOCK_SIZE: usize = 56;
/// Of what the kernel knows about a signal: the handler, the options, where the handler returns to, and the other signals.
const ACTION_SIZE: u64 = 32;
/// Of `struct iovec`: where some bytes are, and how many.
const PART_SIZE: u64 = 16;
const THREAD_ID: i64 = 1;
/// To tell other threads that a lock is free, in the low bits of what `futex` gets.
const FUTEX_KINDS: u64 = 0x7f;
const FUTEX_WAKE: u64 = 1;
/// The clock starts at the first second of 2026, and each instruction takes a nanosecond. So two runs of a program see the same times.
const START_OF_TIME: u64 = 1_767_225_600;
const SECOND: u64 = 1_000_000_000;

/// Memory that a program asks for: only for itself and not from a file, and at an address that it chooses.
const PRIVATE_AND_EMPTY: u64 = 0x22;
const AT_AN_ADDRESS: u64 = 0x10_0010;
const PAGE: u64 = 0x1000;
/// Windows gives memory at multiples of this, and some programs find the start of a block so. For Linux, any page is good.
const BLOCK: u64 = 0x1_0000;
/// What `mmap` lets the program do: read, write and run.
const ACCESSES: u64 = 7;
const SET_THREAD: u64 = 0x1002;
const NO_LIMIT: u64 = u64::MAX;
const STACK_LIMIT: (u64, u64) = (3, 0x80_0000);
const FILES_LIMIT: (u64, u64) = (7, 1024);
/// The size of each text of `struct utsname`.
const NAME_SIZE: usize = 65;
const SYSTEM_NAMES: [&str; 6] = ["Linux", "computer", "6.1.0", "#1 SMP", "x86_64", "(none)"];
/// Where the file of the program is.
const PROGRAM_PATH: &[u8] = b"/program";
/// Without it, the time zone is UTC. libc always looks for it, and no caller can see that it is not there.
const TIME_ZONE: &[u8] = b"/etc/localtime";
/// What one `getrandom` gives.
const MOST_RANDOM: u64 = 0x1_0000;
const LONGEST_PATH: u64 = 4096;

/// None: gander does not know the answer.
pub fn answer(rules: &Rules, world: &mut World, cpu: &mut Cpu, number: u64, arguments: [u64; 4]) -> Result<Option<u64>, Fault> {
    if let Some(result) = rules.results.get(&number) {
        return Ok(Some(*result));
    }
    match know(rules, world, cpu, number, arguments) {
        Ok(result) => Ok(result.map(|result| result as u64)),
        Err(Fault::TooMuch) => Err(Fault::TooMuch),
        Err(_) => Ok(Some(BAD_ADDRESS as u64)),
    }
}

fn know(rules: &Rules, world: &mut World, cpu: &mut Cpu, number: u64, [a, b, c, d]: [u64; 4]) -> Result<Option<i64>, Fault> {
    let is_terminal = a <= LAST_TERMINAL;
    let is_output = is_terminal && a != INPUT;
    Ok(match number {
        0 if a == INPUT => read(rules, world, cpu, &[(b, c)])?, // read
        19 if a == INPUT => {
            let parts = parts_at(cpu, b, c)?;
            read(rules, world, cpu, &parts)? // readv
        }
        1 if is_output => Some(write(world, cpu, &[(b, c)])?), // write
        20 if is_output => {
            let parts = parts_at(cpu, b, c)?;
            Some(write(world, cpu, &parts)?) // writev
        }
        3 => is_terminal.then_some(0), // close
        5 if is_terminal => Some(describe_terminal(world, cpu, a, b)?), // fstat
        262 if is_terminal && memory::read_byte(cpu, b)? == 0 => Some(describe_terminal(world, cpu, a, c)?), // newfstatat, without a path
        8 => is_terminal.then_some(CANNOT_SEEK), // lseek
        16 if is_terminal => match b {
            TERMINAL_SETTINGS => Some(0),
            TERMINAL_SIZE => {
                world.write(cpu, c, &ROWS_AND_COLUMNS)?;
                Some(0)
            }
            _ => Some(NOT_FOR_TERMINALS),
        }, // ioctl
        72 if is_terminal => match b {
            1 | 2 | 4 => Some(0), // F_GETFD, F_SETFD and F_SETFL
            3 => Some(2),         // F_GETFL. The terminal is open to read and to write
            _ => None,
        }, // fcntl
        // No signal comes, so what the program does with them does not matter.
        37 => Some(0), // alarm
        13 => {
            if c != 0 {
                world.fill(cpu, c, 0, ACTION_SIZE)?;
            }
            Some(0) // rt_sigaction
        }
        14 => {
            if c != 0 {
                world.fill(cpu, c, 0, d.min(ACTION_SIZE))?;
            }
            Some(0) // rt_sigprocmask
        }
        228 => {
            let steps = rules.steps_before + cpu.icount();
            world.write(cpu, b, &(START_OF_TIME + steps / SECOND).to_le_bytes())?;
            world.write(cpu, b + 8, &(steps % SECOND).to_le_bytes())?;
            Some(0) // clock_gettime
        }
        186 => Some(THREAD_ID),                             // gettid
        202 if b & FUTEX_KINDS == FUTEX_WAKE => Some(0),    // futex. No other thread waits
        9 if d & PRIVATE_AND_EMPTY == PRIVATE_AND_EMPTY && d & AT_AN_ADDRESS == 0 && b != 0 => Some(match b.checked_next_multiple_of(PAGE) {
            Some(size) => match world.heap.allocate(cpu, size, BLOCK) {
                0 => NO_MEMORY,
                at => {
                    world.areas.add(at, size, permissions_of(c & ACCESSES));
                    world.protect(cpu, at, at + size, permissions_of(c));
                    at as i64
                }
            },
            None => NO_MEMORY,
        }), // mmap
        10 => Some(match a.checked_add(b).and_then(|end| end.checked_next_multiple_of(PAGE)) {
            _ if !a.is_multiple_of(PAGE) => BAD_ARGUMENT,
            Some(end) if end == a || world.protect(cpu, a, end, permissions_of(c)) => 0,
            _ => NO_MEMORY,
        }), // mprotect
        11 => {
            // A part of a block stays.
            if world.heap.size_of(a).is_ok_and(|size| b.checked_next_multiple_of(PAGE) == Some(size)) {
                world.free(cpu, a)?;
            }
            Some(0) // munmap
        }
        12 => Some(world.move_break(cpu, a) as i64), // brk
        63 => {
            let mut names = [0; SYSTEM_NAMES.len() * NAME_SIZE];
            for (place, name) in names.chunks_mut(NAME_SIZE).zip(SYSTEM_NAMES) {
                place[..name.len()].copy_from_slice(name.as_bytes());
            }
            world.write(cpu, a, &names)?;
            Some(0) // uname
        }
        97 => Some(tell_limit(world, cpu, a, b)?),            // getrlimit
        302 if c == 0 => Some(tell_limit(world, cpu, b, d)?), // prlimit64
        89 => read_link(world, cpu, a, b, c)?,                // readlink
        267 => read_link(world, cpu, b, c, d)?,               // readlinkat
        2 | 4 | 6 | 21 => find_file(cpu, a)?,          // open, stat, lstat and access
        257 | 262 | 269 => find_file(cpu, b)?,         // openat, newfstatat and faccessat
        158 if a == SET_THREAD => {
            registers::set_thread(cpu, b);
            Some(0)
        }
        158 => Some(BAD_ARGUMENT), // arch_prctl
        218 => Some(THREAD_ID),    // set_tid_address
        273 => Some(0),            // set_robust_list
        334 => Some(UNKNOWN_CALL), // rseq, which old systems do not have
        318 => {
            // They only have to look like chance, and be the same in each run.
            let mut state = cpu.icount();
            let bytes: Vec<u8> = (0..b.min(MOST_RANDOM)).map(|_| mix(&mut state)).collect();
            world.write(cpu, a, &bytes)?;
            Some(bytes.len() as i64) // getrandom
        }
        _ => None,
    })
}

/// SplitMix64.
fn mix(state: &mut u64) -> u8 {
    *state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let mut value = *state;
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    (value >> 56) as u8
}

fn tell_limit(world: &mut World, cpu: &mut Cpu, kind: u64, to: u64) -> Result<i64, Fault> {
    let limit = [STACK_LIMIT, FILES_LIMIT].iter().find(|(known, _)| *known == kind).map_or(NO_LIMIT, |(_, limit)| *limit);
    if to != 0 {
        world.write(cpu, to, &limit.to_le_bytes())?;
        world.write(cpu, to + 8, &NO_LIMIT.to_le_bytes())?;
    }
    Ok(0)
}

/// Only the program knows which file it is.
fn read_link(world: &mut World, cpu: &mut Cpu, path: u64, to: u64, size: u64) -> Result<Option<i64>, Fault> {
    if memory::read_text(cpu, path, LONGEST_PATH)? != b"/proc/self/exe" {
        return Ok(None);
    }
    let path = &PROGRAM_PATH[..PROGRAM_PATH.len().min(size as usize)];
    world.write(cpu, to, path)?;
    Ok(Some(path.len() as i64))
}

/// None: only the user knows if there is such a file.
fn find_file(cpu: &mut Cpu, path: u64) -> Result<Option<i64>, Fault> {
    Ok((memory::read_text(cpu, path, LONGEST_PATH)? == TIME_ZONE).then_some(NOT_FOUND))
}

fn read(rules: &Rules, world: &mut World, cpu: &mut Cpu, parts: &[(u64, u64)]) -> Result<Option<i64>, Fault> {
    let Some(input) = &rules.input else { return Ok(None) };
    let before = world.taken;
    for (to, size) in parts {
        let left = &input[world.taken..];
        let bytes = &left[..left.len().min(*size as usize)];
        world.write(cpu, *to, bytes)?;
        world.taken += bytes.len();
    }
    Ok(Some((world.taken - before) as i64))
}

fn write(world: &mut World, cpu: &mut Cpu, parts: &[(u64, u64)]) -> Result<i64, Fault> {
    let mut written = 0;
    for (from, size) in parts {
        let bytes = memory::read(cpu, *from, *size)?;
        written += bytes.len() as i64;
        Rc::make_mut(&mut world.output).extend(bytes);
    }
    Ok(written)
}

fn parts_at(cpu: &mut Cpu, at: u64, count: u64) -> Result<Vec<(u64, u64)>, Fault> {
    (0..count).map(|i| Ok((memory::read_word(cpu, at + i * PART_SIZE)?, memory::read_word(cpu, at + i * PART_SIZE + 8)?))).collect()
}

fn describe_terminal(world: &mut World, cpu: &mut Cpu, number: u64, to: u64) -> Result<i64, Fault> {
    let mut about = [0; STAT_SIZE];
    about[KIND..KIND + 4].copy_from_slice(&TERMINAL_KIND.to_le_bytes());
    if number != INPUT {
        about[BLOCK_SIZE] = 1;
    }
    world.write(cpu, to, &about)?;
    Ok(0)
}
