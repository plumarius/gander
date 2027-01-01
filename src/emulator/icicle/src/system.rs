//! What Linux answers to a program, when that does not need a system. `file_calls` and `path_calls` have what is about files.
use icicle_vm::cpu::Cpu;

use crate::{
    areas::permissions_of,
    file_calls::{self, AT_AN_ADDRESS, WITHOUT_FILE},
    memory::{Fault, PAGE},
    path_calls,
    refusal::{BAD_ADDRESS, BAD_ARGUMENT, NO_MEMORY, NO_SUCH_CALL, Refusal, Result},
    registers,
    world::{Rules, World},
};

/// Of what the kernel knows about a signal: the handler, the options, where the handler returns to, and the other signals.
const ACTION_SIZE: u64 = 32;
const THREAD_ID: u64 = 1;
/// To tell other threads that a lock is free, in the low bits of what `futex` gets.
const FUTEX_KINDS: u64 = 0x7f;
const FUTEX_WAKE: u64 = 1;
/// The clock starts at the first second of 2026, and each instruction takes a nanosecond. So two runs of a program see the same times.
pub const START_OF_TIME: u64 = 1_767_225_600;
const SECOND: u64 = 1_000_000_000;

const PRIVATE: u64 = 2;
const AT_THIS_ADDRESS: u64 = 0x10;
const FORGET: u64 = 4;
/// Advice about memory that changes nothing that the program can see: how it will use it, that Linux can take it back, its page size, and the file of a crash.
const ADVICE: [u64; 11] = [0, 1, 2, 3, 8, 14, 15, 16, 17, 20, 21];
/// The names of the thread and of a part of the memory, which only other programs see.
const NAMES: [u64; 2] = [15, 0x5356_4d41];
/// The bits of the processors: only the first one.
const PROCESSORS: u64 = 1;
const SET_THREAD: u64 = 0x1002;
const NO_LIMIT: u64 = u64::MAX;
const STACK_LIMIT: (u64, u64) = (3, 0x80_0000);
const FILES_LIMIT: (u64, u64) = (7, 1024);
/// The size of each text of `struct utsname`.
const NAME_SIZE: usize = 65;
const SYSTEM_NAMES: [&str; 6] = ["Linux", "computer", "6.1.0", "#1 SMP", "x86_64", "(none)"];
/// What one `getrandom` gives.
const MOST_RANDOM: u64 = 0x1_0000;

/// None: gander does not know the answer.
pub fn answer(rules: &Rules, world: &mut World, cpu: &mut Cpu, number: u64, arguments: [u64; 6]) -> std::result::Result<Option<u64>, Fault> {
    let given = rules.results.get(&number).copied();
    if path_calls::place_of_path(number).is_some() {
        let result = path_calls::answer(world, cpu, number, arguments, given);
        return finish(world, cpu, result).map(|result| result.or(given));
    }
    if given.is_some() {
        return Ok(given);
    }
    let result = know(rules, world, cpu, number, arguments);
    finish(world, cpu, result)
}

fn finish(world: &World, cpu: &Cpu, result: Result<u64>) -> std::result::Result<Option<u64>, Fault> {
    match result {
        Ok(result) => Ok(Some(result)),
        Err(Refusal::Error(error)) => Ok(Some(error as u64)),
        Err(Refusal::Unknown) => Ok(None),
        // Linux only looks at whole pages, so it would use the bytes around a block, or of one that is free. That is a bug of the program.
        Err(Refusal::Fault(Fault::Read(at) | Fault::Write(at))) if !world.is_next_to_memory(cpu, at) => finish(world, cpu, Err(BAD_ADDRESS)),
        Err(Refusal::Fault(fault)) => Err(fault),
    }
}

fn know(rules: &Rules, world: &mut World, cpu: &mut Cpu, number: u64, arguments: [u64; 6]) -> Result<u64> {
    let [a, b, c, d, ..] = arguments;
    Ok(match number {
        // No signal comes, so what the program does with them does not matter.
        37 => 0, // alarm
        13 => {
            if c != 0 {
                world.fill(cpu, c, 0, ACTION_SIZE)?;
            }
            0 // rt_sigaction
        }
        14 => {
            if c != 0 {
                world.fill(cpu, c, 0, d.min(ACTION_SIZE))?;
            }
            0 // rt_sigprocmask
        }
        228 => {
            let steps = rules.steps_before + cpu.icount();
            world.write(cpu, b, &(START_OF_TIME + steps / SECOND).to_le_bytes())?;
            world.write(cpu, b + 8, &(steps % SECOND).to_le_bytes())?;
            0 // clock_gettime
        }
        39 | 186 => THREAD_ID,                     // getpid, gettid
        202 if b & FUTEX_KINDS == FUTEX_WAKE => 0, // futex. No other thread waits
        9 if d & (PRIVATE | WITHOUT_FILE | AT_AN_ADDRESS) == PRIVATE | WITHOUT_FILE && b != 0 => {
            let size = b.checked_next_multiple_of(PAGE).ok_or(NO_MEMORY)?;
            world.map(cpu, size, c, &[])? // mmap
        }
        9 if d & (PRIVATE | WITHOUT_FILE | AT_AN_ADDRESS) == PRIVATE | WITHOUT_FILE | AT_THIS_ADDRESS && b != 0 => {
            // In the place of memory that the program has, such as the addresses that it kept for its code.
            let end = end_of_pages(a, b)?;
            let areas = world.areas_of(a, end).unwrap_or_default();
            if areas.iter().map(|area| area.end - area.start).sum::<u64>() != end - a {
                return Err(Refusal::Unknown);
            }
            world.clear(cpu, &areas)?;
            world.protect(cpu, a, end, permissions_of(c));
            a
        }
        28 if c == FORGET || ADVICE.contains(&c) => {
            let areas = world.areas_of(a, end_of_pages(a, b)?).ok_or(NO_MEMORY)?;
            if c == FORGET {
                world.clear(cpu, &areas)?;
            }
            0 // madvise
        }
        10 => match end_of_pages(a, b)? {
            end if world.protect(cpu, a, end, permissions_of(c)) => 0,
            _ => return Err(NO_MEMORY),
        }, // mprotect
        11 => {
            // A part of a block stays.
            if world.heap.size_of(a).is_ok_and(|size| b.checked_next_multiple_of(PAGE) == Some(size)) {
                world.free(cpu, a)?;
            }
            0 // munmap
        }
        12 => world.move_break(cpu, a), // brk
        63 => {
            let mut names = [0; SYSTEM_NAMES.len() * NAME_SIZE];
            for (place, name) in names.chunks_mut(NAME_SIZE).zip(SYSTEM_NAMES) {
                place[..name.len()].copy_from_slice(name.as_bytes());
            }
            world.write(cpu, a, &names)?;
            0 // uname
        }
        97 => tell_limit(world, cpu, a, b)?,             // getrlimit
        302 if c == 0 => tell_limit(world, cpu, b, d)?, // prlimit64
        158 if a == SET_THREAD => {
            registers::set_thread(cpu, b);
            0
        }
        158 => return Err(BAD_ARGUMENT), // arch_prctl
        157 if NAMES.contains(&a) => 0, // prctl
        204 if b < 8 || !b.is_multiple_of(8) => return Err(BAD_ARGUMENT),
        204 if a <= THREAD_ID => {
            world.write(cpu, c, &PROCESSORS.to_le_bytes())?;
            8 // sched_getaffinity
        }
        218 => THREAD_ID,                // set_tid_address
        273 => 0,                        // set_robust_list
        // rseq, statx and faccessat2, which old systems do not have. A libc then does the same with the calls of before.
        332 | 334 | 439 => return Err(NO_SUCH_CALL),
        318 => {
            // They only have to look like chance, and be the same in each run.
            let mut state = cpu.icount();
            let bytes: Vec<u8> = (0..b.min(MOST_RANDOM)).map(|_| mix(&mut state)).collect();
            world.write(cpu, a, &bytes)?;
            bytes.len() as u64 // getrandom
        }
        _ => return file_calls::answer(rules, world, cpu, number, arguments),
    })
}

/// Where some pages end. An error: `at` is not the start of a page.
fn end_of_pages(at: u64, size: u64) -> Result<u64> {
    if !at.is_multiple_of(PAGE) {
        return Err(BAD_ARGUMENT);
    }
    at.checked_add(size).and_then(|end| end.checked_next_multiple_of(PAGE)).ok_or(NO_MEMORY)
}

/// SplitMix64.
fn mix(state: &mut u64) -> u8 {
    *state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let mut value = *state;
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    (value >> 56) as u8
}

fn tell_limit(world: &mut World, cpu: &mut Cpu, kind: u64, to: u64) -> Result<u64> {
    let limit = [STACK_LIMIT, FILES_LIMIT].iter().find(|(known, _)| *known == kind).map_or(NO_LIMIT, |(_, limit)| *limit);
    if to != 0 {
        world.write(cpu, to, &limit.to_le_bytes())?;
        world.write(cpu, to + 8, &NO_LIMIT.to_le_bytes())?;
    }
    Ok(0)
}
