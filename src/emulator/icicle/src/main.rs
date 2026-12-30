//! An emulator that a client controls with the GDB Remote Serial Protocol, on stdin and stdout.
//! It starts with no memory. The packets that GDB does not have start with `QGander`.
mod areas;
mod file_calls;
mod files;
mod fuzz;
mod heap;
mod history;
mod libc;
mod machine;
mod memory;
mod opened;
mod packet;
mod path_calls;
mod paths;
mod program;
mod refusal;
mod registers;
mod setup;
mod stop;
mod system;
mod translated;
mod world;
mod x86;

use std::{io::Write, path::PathBuf, time::Duration};

use machine::Machine;
use packet::Input;
use stop::Stop;

const OK: &str = "OK";
/// The client asked for something that is not possible, such as memory that does not exist.
const ERROR: &str = "E01";

fn main() {
    let processors = PathBuf::from(std::env::args_os().nth(1).expect("the folder with the descriptions of the processors"));
    let mut machine = Machine::new(&processors);
    let input = Input::start(machine.interrupt());
    let mut output = std::io::stdout();
    let mut needs_ack = true;
    for packet in input.packets {
        if needs_ack {
            output.write_all(b"+").unwrap();
        }
        needs_ack &= packet != b"QStartNoAckMode";
        if packet == b"k" {
            return;
        }
        let answer = answer(&mut machine, &packet).unwrap_or_else(|| ERROR.into());
        if packet::write(&mut output, answer.as_bytes()).is_err() {
            return; // the client is gone
        }
    }
}

/// None: the packet is wrong, or what it asks for is not possible.
fn answer(machine: &mut Machine, packet: &[u8]) -> Option<String> {
    if let Some(rest) = packet.strip_prefix(b"X") {
        let split = rest.iter().position(|byte| *byte == b':')?;
        let (at, size) = two_numbers(std::str::from_utf8(&rest[..split]).ok()?)?;
        let bytes = &rest[split + 1..];
        return (bytes.len() as u64 == size && machine.write(at, bytes)).then(|| OK.into());
    }
    let text = std::str::from_utf8(packet).ok()?;
    if let Some(rest) = text.strip_prefix("QGander.") {
        let (name, value) = rest.split_once(':').unwrap_or((rest, ""));
        return match name {
            "run" => {
                let fuzzer = machine.fuzz(Duration::from_millis(number(value)?))?;
                Some(format!("{:x},{:x},{:x}", fuzzer.runs, fuzzer.corpus.len(), fuzzer.places.all.len()))
            }
            "back" => Some(stop_text(machine.back_to(number(value)?))),
            _ => setup::change(machine, name, value).filter(|is_done| *is_done).map(|_| OK.into()),
        };
    }
    if let Some(rest) = text.strip_prefix("qGander.") {
        let (name, value) = rest.split_once(':').unwrap_or((rest, ""));
        return look(machine, name, value);
    }
    if let Some(range) = text.strip_prefix("qXfer:features:read:target.xml:") {
        let (at, size) = two_numbers(range)?;
        return Some(part_of(&registers::describe(), at as usize, size as usize));
    }
    match text {
        "QStartNoAckMode" => return Some(OK.into()),
        "?" => return Some(stop_text(&machine.last_stop)),
        "g" => return Some(all_to_hex(&machine.registers())),
        "c" => return Some(stop_text(machine.run())),
        "s" => return Some(stop_text(machine.step())),
        "bs" => return Some(stop_text(machine.step_back())),
        _ => {}
    }
    if text.starts_with("qSupported") {
        return Some("PacketSize=1000000;QStartNoAckMode+;qXfer:features:read+;ReverseStep+".into());
    }
    let rest = text.get(1..)?;
    match text.as_bytes()[0] {
        b'm' => two_numbers(rest).and_then(|(at, size)| machine.read(at, size)).map(|bytes| to_hex(&bytes)),
        b'P' => {
            let (number, value) = rest.split_once('=')?;
            machine.set_register(usize::from_str_radix(number, 16).ok()?, &from_hex(value)?).then(|| OK.into())
        }
        kind @ (b'Z' | b'z') => {
            // Only the type 0, a breakpoint in the code.
            let (at, _) = two_numbers(rest.strip_prefix("0,")?)?;
            machine.set_breakpoint(at, kind == b'Z');
            Some(OK.into())
        }
        _ => Some(String::new()), // not supported
    }
}

/// What only our emulator knows. An empty answer: there is no such thing.
fn look(machine: &mut Machine, name: &str, value: &str) -> Option<String> {
    match name {
        "output" => Some(to_hex(machine.output())),
        "written" => Some(machine.files().written().map(|(path, bytes)| format!("{},{:x};", to_hex(path), bytes.len())).collect()),
        "file" => {
            let files = machine.files();
            Some(files.find(&from_hex(value)?).map_or(String::new(), |file| format!("{:x},{}", files.bytes(file).len(), to_hex(&files.bytes(file)))))
        }
        "unknownPath" => Some(to_hex(&machine.unknown_path().unwrap_or_default())),
        "heapEnd" => Some(format!("{:x}", machine.heap_end())),
        "block" => Some(machine.block_at(number(value)?).map_or(String::new(), |block| format!("{:x},{:x},{}", block.at, block.size, u8::from(block.is_free)))),
        "call" => {
            let call = machine.last_call(number(value)?);
            Some(call.map_or(String::new(), |call| format!("{:x},{:x},{:x},{}", call.to, call.steps, call.stack, all_to_hex(&call.registers))))
        }
        "reached" => Some(machine.reached()?.iter().map(|range| format!("{:x},{:x};", range.start, range.end)).collect()),
        "entry" => Some(to_hex(&machine.fuzzer.as_ref()?.corpus.get(number(value)? as usize)?.input)),
        "place" => {
            let place = machine.fuzzer.as_ref()?.places.all.get(number(value)? as usize)?;
            Some(format!("{},{:x},{:x},{}", place.reason.describe().1, place.at, place.inputs, to_hex(&place.shortest)))
        }
        _ => None,
    }
}

/// What stopped the program is in fields of our own, which other clients ignore.
fn stop_text(stop: &Stop) -> String {
    let (signal, reason) = stop.reason.describe();
    let mut text = format!("T{signal:02x}gander.reason:{reason};gander.steps:{:x};", stop.steps);
    if let Some(address) = stop.reason.address() {
        text += &format!("gander.address:{address:x};");
    }
    text
}

fn part_of(text: &str, at: usize, size: usize) -> String {
    let rest = text.get(at..).unwrap_or("");
    if rest.len() <= size { format!("l{rest}") } else { format!("m{}", &rest[..size]) }
}

/// Two hexadecimal numbers, as in `401000,20`.
fn two_numbers(text: &str) -> Option<(u64, u64)> {
    let (first, second) = text.split_once(',')?;
    Some((number(first)?, number(second)?))
}

fn number(text: &str) -> Option<u64> {
    u64::from_str_radix(text, 16).ok()
}

fn all_to_hex(values: &[Vec<u8>]) -> String {
    values.iter().map(|bytes| to_hex(bytes)).collect()
}

fn to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    bytes.iter().flat_map(|byte| [DIGITS[(byte >> 4) as usize] as char, DIGITS[(byte & 15) as usize] as char]).collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok()).collect()
}
