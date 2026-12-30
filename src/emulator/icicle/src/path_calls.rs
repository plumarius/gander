//! What Linux answers when a program names a file by its path. gander knows the files that the user gave, and what the program did with them.
use icicle_vm::cpu::Cpu;

use crate::{
    file_calls,
    files::Files,
    memory,
    opened::Kind,
    refusal::{BAD_ARGUMENT, EXISTS, NO_ACCESS, NOT_A_FOLDER, NOT_FOUND, Refusal, Result},
    world::World,
};

/// What the program asks `open` for.
const CREATES: u64 = 0x40;
/// The file must not be there before.
const ONLY_NEW: u64 = 0x80;
const EMPTIES: u64 = 0x200;
const ONLY_FOLDERS: u64 = 0x1_0000;
/// Not to read or write it, but to say it in other calls.
const ONLY_PLACE: u64 = 0x20_0000;
const CREAT: u64 = CREATES | EMPTIES | 1;

/// In the place of a folder: the one of the program.
const HERE: i32 = -100;
const REMOVES_FOLDER: u64 = 0x200;
const OF_DESCRIPTOR: u64 = 0x1000;
const LONGEST_PATH: u64 = 4096;
/// Where the file of the program is, and what the program calls it.
const PROGRAM_PATH: &[u8] = b"/program";
const OWN_FILE: &[u8] = b"/proc/self/exe";
const RUN: u64 = 1;

/// Whether a system call finds a file by its path. Then a result of the user is only for the files that gander does not know.
pub fn has_path(number: u64) -> bool {
    place_of_path(number).is_some()
}

/// Which argument is the path.
fn place_of_path(number: u64) -> Option<usize> {
    match number {
        2 | 4 | 6 | 21 | 82 | 85 | 87 | 89 => Some(0),
        257 | 262 | 263 | 267 | 269 => Some(1),
        _ => None,
    }
}

/// The path of a call that stopped the program because only the user knows if there is such a file.
pub fn unknown_path(files: &Files, cpu: &mut Cpu, number: u64, arguments: [u64; 6]) -> Option<Vec<u8>> {
    let wants_folder = matches!(number, 2 | 257) && arguments[place_of_path(number)? + 1] & ONLY_FOLDERS != 0;
    let path = memory::read_text(cpu, arguments[place_of_path(number)?], LONGEST_PATH).ok()?;
    (!wants_folder && files.find(&path) == Err(Refusal::Unknown)).then_some(path)
}

/// What is there is not a normal file.
const OF_SYSTEM: [&[u8]; 3] = [b"/dev/", b"/proc/", b"/sys/"];

/// Whether a result of the system call is a descriptor.
pub fn opens(number: u64) -> bool {
    matches!(number, 2 | 85 | 257)
}

/// `given`: what the user says about the files that gander does not know.
pub fn answer(world: &mut World, cpu: &mut Cpu, number: u64, [a, b, c, d, ..]: [u64; 6], given: Option<u64>) -> Result<u64> {
    let here = HERE as u64;
    match number {
        2 => open(world, cpu, here, a, b, given),
        257 => open(world, cpu, a, b, c, given), // openat
        85 => open(world, cpu, here, a, CREAT, given),
        262 if d & OF_DESCRIPTOR != 0 && memory::read_byte(cpu, b)? == 0 => file_calls::describe(world, cpu, a, c), // newfstatat
        262 => describe(world, cpu, a, b, c),
        4 | 6 => describe(world, cpu, here, a, b), // stat and lstat
        21 => access(&world.files, cpu, here, a, b),
        269 => access(&world.files, cpu, a, b, c), // faccessat
        87 => remove(world, cpu, here, a),         // unlink
        263 if c & REMOVES_FOLDER == 0 => remove(world, cpu, a, b), // unlinkat
        82 => {
            let [from, to] = [path_at(&world.files, cpu, here, a)?, path_at(&world.files, cpu, here, b)?];
            world.files.rename(&from, &to).map(|()| 0)
        }
        89 => read_link(world, cpu, here, a, b, c),
        267 => read_link(world, cpu, a, b, c, d), // readlinkat
        _ => Err(Refusal::Unknown),
    }
}

/// `folder`: where a path starts that does not start with `/`.
fn path_at(files: &Files, cpu: &mut Cpu, folder: u64, at: u64) -> Result<Vec<u8>> {
    let path = memory::read_text(cpu, at, LONGEST_PATH)?;
    if path.is_empty() {
        return Err(NOT_FOUND);
    }
    if path[0] != b'/' && folder as i32 != HERE {
        files.opened(folder)?;
        return Err(NOT_A_FOLDER);
    }
    Ok(path)
}

fn open(world: &mut World, cpu: &mut Cpu, folder: u64, path: u64, flags: u64, given: Option<u64>) -> Result<u64> {
    let path = path_at(&world.files, cpu, folder, path)?;
    let has = |flag| flags & flag != 0;
    if has(ONLY_PLACE) {
        return Err(Refusal::Unknown);
    }
    world.files.free_descriptor(0)?;
    let can_make = has(CREATES) && !has(ONLY_FOLDERS) && !path.ends_with(b"/") && !OF_SYSTEM.iter().any(|folder| path.starts_with(folder));
    let file = match world.files.find(&path) {
        Ok(_) if has(CREATES) && has(ONLY_NEW) => return Err(EXISTS),
        Ok(_) if has(ONLY_FOLDERS) => return Err(NOT_A_FOLDER),
        Ok(file) => {
            if has(EMPTIES) {
                world.files.resize(file, 0)?;
            }
            file
        }
        Err(NOT_FOUND) if has(CREATES) => world.files.make(&path),
        Err(Refusal::Unknown) if can_make && given.is_some_and(|result| Refusal::Error(result as i64) == NOT_FOUND) => world.files.make(&path),
        // An old file with this path would be empty now, so it does not matter if there was one.
        Err(Refusal::Unknown) if can_make && given.is_none() && has(EMPTIES) && !has(ONLY_NEW) => world.files.make(&path),
        Err(refusal) => return Err(refusal),
    };
    world.files.open(file, flags)
}

fn describe(world: &mut World, cpu: &mut Cpu, folder: u64, path: u64, to: u64) -> Result<u64> {
    let path = path_at(&world.files, cpu, folder, path)?;
    let file = world.files.find(&path)?;
    file_calls::write_description(world, cpu, Kind::File(file), to)
}

fn access(files: &Files, cpu: &mut Cpu, folder: u64, path: u64, wanted: u64) -> Result<u64> {
    if wanted > 7 {
        return Err(BAD_ARGUMENT);
    }
    let path = path_at(files, cpu, folder, path)?;
    files.find(&path)?;
    if wanted & RUN != 0 { Err(NO_ACCESS) } else { Ok(0) }
}

fn remove(world: &mut World, cpu: &mut Cpu, folder: u64, path: u64) -> Result<u64> {
    let path = path_at(&world.files, cpu, folder, path)?;
    world.files.find(&path)?;
    world.files.remove(&path);
    Ok(0)
}

/// Only the program knows which file it is. The other files are not links.
fn read_link(world: &mut World, cpu: &mut Cpu, folder: u64, path: u64, to: u64, size: u64) -> Result<u64> {
    let path = path_at(&world.files, cpu, folder, path)?;
    if path != OWN_FILE {
        world.files.find(&path)?;
        return Err(BAD_ARGUMENT);
    }
    let path = &PROGRAM_PATH[..PROGRAM_PATH.len().min(size as usize)];
    world.write(cpu, to, path)?;
    Ok(path.len() as u64)
}

