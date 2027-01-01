//! Makes a new input from another one, at random.
use std::ops::Range;

use super::{comparisons::Replacement, random::Random};

const LONGEST_PART: usize = 32;
const LONGEST_COPY: usize = 64;
/// The sizes of the parts that `steps` repeats. 3 is such as `%20`, 4 such as `&lt;` or `\x20`, and 6 such as `\u0020`.
const PARTS: [usize; 5] = [1, 2, 3, 4, 6];
/// More digits do not fit in a number of 64 bits for sure.
const DIGITS: usize = 18;
const BYTES: [u8; 10] = [0, 1, 0x7f, 0x80, 0xff, b' ', b'0', b'"', b'-', b'\n'];
const NUMBERS: [u32; 8] = [0, 1, u32::MAX, i32::MAX as u32, 1 << 31, 1 << 16, 1 << 8, u16::MAX as u32];

/// How many numbers of an input `steps` changes.
const MOST_NUMBERS: usize = 16;
/// Where the numbers of a program often end.
const LIMITS: [u64; 15] = [127, 128, 255, 256, 32767, 32768, 65535, 65536, 0x7fff_ffff, 0x8000_0000, 0xffff_ffff, 0x1_0000_0000, i64::MAX as u64, 1 << 63, u64::MAX];

/// What a change can use.
pub struct Material<'a> {
    pub corpus: &'a [super::Entry],
    pub words: &'a [Vec<u8>],
    pub longest: usize,
}

/// `focus`: the bytes of `from` that change what the program does.
pub fn mutate(random: &mut Random, from: &[u8], focus: &[usize], Material { corpus, words, longest }: &Material) -> Vec<u8> {
    let mut input = from.to_vec();
    // Once for each input and not for each change: long inputs are slow.
    if !input.is_empty() && random.one_in(64) {
        repeat_part(random, &mut input);
    }
    if random.one_in(64) {
        change_number(random, &mut input);
    }
    for _ in 0..1usize << random.below(5) {
        if input.is_empty() {
            input.push(random.next() as u8);
            continue;
        }
        let size = input.len();
        let at = choose_place(random, focus, size);
        match random.below(10) {
            0 => input[at] ^= 1 << random.below(8),
            1 => input[at] = random.next() as u8,
            2 => input[at] = *random.choose(&BYTES),
            3 => input[at] = input[at].wrapping_add(random.below(35) as u8).wrapping_sub(17),
            4 => drop(input.drain(at..at + 1 + random.below((size - at).min(LONGEST_PART)))),
            5 => {
                let part = input[at..at + 1 + random.below((size - at).min(LONGEST_PART))].to_vec();
                let to = random.below(size + 1);
                input.splice(to..to, part);
            }
            6 => input.truncate(1 + random.below(size)),
            7 if !words.is_empty() => {
                let word = random.choose(words).clone();
                let replaced = if random.one_in(2) { 0 } else { word.len().min(size - at) };
                input.splice(at..at + replaced, word);
            }
            8 => {
                let bytes = random.choose(&NUMBERS).to_le_bytes();
                let count = (*random.choose(&[1, 2, 4])).min(size - at);
                let mut bytes = bytes[..count].to_vec();
                if random.one_in(2) {
                    bytes.reverse();
                }
                input[at..at + count].copy_from_slice(&bytes);
            }
            _ => {
                let other = &random.choose(corpus).input;
                if !other.is_empty() {
                    let start = random.below(other.len());
                    let end = start + 1 + random.below((other.len() - start).min(LONGEST_COPY));
                    let to = random.below(size + 1);
                    input.splice(to..to, other[start..end].iter().copied());
                }
            }
        }
    }
    input.truncate(*longest);
    input
}

/// The same bytes many times, which is what goes over the end of a buffer.
fn repeat_part(random: &mut Random, input: &mut Vec<u8>) {
    let at = random.below(input.len());
    let size = if random.one_in(2) { 1 } else { 1 + random.below((input.len() - at).min(LONGEST_PART)) };
    let part = if random.one_in(4) { vec![*random.choose(&BYTES); size] } else { input[at..at + size].to_vec() };
    input.splice(at..at, repeated(random, &part));
}

/// From 16 to 2048 bytes, and about as often in each power of two.
fn repeated(random: &mut Random, part: &[u8]) -> Vec<u8> {
    let half = 16usize << random.below(7);
    part.repeat((half + random.below(half)) / part.len() + 1)
}

/// Another value for a number that the input has as text.
fn change_number(random: &mut Random, input: &mut Vec<u8>) {
    let all = numbers(input);
    if all.is_empty() {
        return;
    }
    let place = random.choose(&all).clone();
    let value = input[place.clone()].iter().fold(0, |value, digit| value * 10 + u64::from(digit - b'0'));
    let value = match random.below(6) {
        0 => value + 1,
        1 => value.saturating_sub(1),
        2 => value / 2,
        3 => value * 2,
        4 => random.next() >> random.below(64),
        _ => *random.choose(&LIMITS),
    };
    input.splice(place, value.to_string().into_bytes());
}

/// Where the input has digits, at most `DIGITS` together.
fn numbers(input: &[u8]) -> Vec<Range<usize>> {
    let mut all: Vec<Range<usize>> = vec![];
    for at in (0..input.len()).filter(|at| input[*at].is_ascii_digit()) {
        match all.last_mut() {
            Some(last) if last.end == at && last.len() < DIGITS => last.end += 1,
            _ => all.push(at..at + 1),
        }
    }
    all
}

/// The changes that each entry gets once: bytes with values that are often special, limits in the place of the first numbers of a text, and short parts many times.
pub fn steps(random: &mut Random, input: &[u8], focus: &[usize]) -> Vec<Replacement> {
    let mut all = vec![];
    for &at in focus {
        let now = input[at];
        for value in [now.wrapping_add(1), now.wrapping_sub(1), now / 2, now.wrapping_mul(2), 0, 1, 0x10, 0x7f, 0x80, 0xff] {
            if value != now {
                all.push(Replacement { at, size: 1, bytes: vec![value] });
            }
        }
    }
    for place in numbers(input).into_iter().take(MOST_NUMBERS) {
        all.extend(LIMITS.map(|limit| Replacement { at: place.start, size: place.len(), bytes: limit.to_string().into_bytes() }));
    }
    for &at in focus {
        for part in PARTS.iter().filter_map(|size| input.get(at..at + size)) {
            all.push(Replacement { at, size: 0, bytes: repeated(random, part) });
        }
    }
    all
}

fn choose_place(random: &mut Random, focus: &[usize], size: usize) -> usize {
    if !focus.is_empty() && !random.one_in(8) {
        let at = *random.choose(focus);
        if at < size {
            return at; // the input can be shorter now
        }
    }
    random.below(size)
}

/// A digit for a digit and a letter for a letter, so a text often keeps its meaning.
pub fn another_like(random: &mut Random, byte: u8) -> u8 {
    let group = match byte {
        b'0'..=b'9' => b'0'..=b'9',
        b'a'..=b'f' => b'a'..=b'f',
        b'g'..=b'z' => b'g'..=b'z',
        b'A'..=b'F' => b'A'..=b'F',
        b'G'..=b'Z' => b'G'..=b'Z',
        1..=31 => 1..=31,
        128..=255 => 128..=255,
        _ => return byte ^ (1 + random.below(31) as u8),
    };
    let size = usize::from(group.end() - group.start()) + 1;
    group.start() + ((usize::from(byte - group.start()) + 1 + random.below(size - 1)) % size) as u8
}
