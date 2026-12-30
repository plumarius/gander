//! The packets that get a program ready, before it runs.
use crate::{
    from_hex,
    fuzz::{InputPlace, Setup, SizePlace},
    libc::Function,
    machine::{Machine, Permissions},
    number, two_numbers,
    world::{Answer, Hook},
};

/// None: the packet is wrong. false: what it asks for is not possible.
pub fn change(machine: &mut Machine, name: &str, value: &str) -> Option<bool> {
    match name {
        "map" => {
            let (range, permissions) = value.rsplit_once(',')?;
            let (at, size) = two_numbers(range)?;
            let has = |letter| permissions.contains(letter);
            return Some(machine.map(at, size, Permissions { read: has('r'), write: has('w'), execute: has('x') }));
        }
        "hook" => return add_hook(machine, value),
        "heap" => return Some(machine.start_heap(number(value)?)),
        "thread" => machine.set_thread_start(number(value)?),
        "result" => {
            let (system_call, result) = two_numbers(value)?;
            machine.set_result(system_call, result);
        }
        "linux" => machine.set_linux_from(number(value)?),
        "input" => machine.set_input(from_hex(value)?),
        "file" => {
            let (path, bytes) = value.split_once(',')?;
            machine.give_file(&from_hex(path)?, from_hex(bytes)?);
        }
        "begin" => machine.begin(),
        "fuzz" => return start_fuzzer(machine, value),
        "seed" => machine.fuzzer.as_mut()?.add_seed(from_hex(value)?),
        _ => return None,
    }
    Some(true)
}

/// `bytes:7e0000001000;longest:1000;code:401000,2000;end:7fffffff0000;random:1;register:5;memory:7fff007fefe8`. In the place of `bytes`, there can be `text:7e0000001000` or `file:612e747874`.
fn start_fuzzer(machine: &mut Machine, text: &str) -> Option<bool> {
    let mut setup = Setup { input: InputPlace::File(vec![]), longest: 0, sizes: vec![], code: vec![], end: 0, random: 0 };
    for part in text.split(';') {
        match part.split_once(':').unwrap_or((part, "")) {
            ("bytes", at) => setup.input = InputPlace::Memory { at: number(at)?, ends_with_zero: false },
            ("text", at) => setup.input = InputPlace::Memory { at: number(at)?, ends_with_zero: true },
            ("file", path) => setup.input = InputPlace::File(from_hex(path)?),
            ("longest", size) => setup.longest = number(size)? as usize,
            ("code", range) => setup.code.push(two_numbers(range).map(|(start, size)| start..start + size)?),
            ("end", at) => setup.end = number(at)?,
            ("random", start) => setup.random = number(start)?,
            ("register", register) => setup.sizes.push(SizePlace::Register(number(register)? as usize)),
            ("memory", at) => setup.sizes.push(SizePlace::Memory(number(at)?)),
            _ => return None,
        }
    }
    Some(!setup.code.is_empty() && machine.start_fuzzer(setup))
}

/// `401000;inside;name:malloc`, `7f0000000000;result:5` or `7f0000010000;otherwise:7ff400001000`. false: gander does not know what the function does.
fn add_hook(machine: &mut Machine, text: &str) -> Option<bool> {
    let mut parts = text.split(';');
    let at = number(parts.next()?)?;
    let mut hook = Hook { answer: None, otherwise: None };
    let mut is_inside = false;
    for part in parts {
        match part.split_once(':') {
            None if part == "inside" => is_inside = true,
            Some(("name", name)) => hook.answer = Function::named(name).map(Answer::Simulation),
            Some(("result", value)) => hook.answer = Some(Answer::Result(number(value)?)),
            Some(("otherwise", at)) => hook.otherwise = Some(number(at)?),
            _ => return None,
        }
    }
    Some((hook.answer.is_some() || hook.otherwise.is_some()) && machine.add_hook(at, hook, is_inside))
}
