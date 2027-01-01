//! What is the same for each input.
use std::ops::Range;

/// Where the program gets the input.
pub enum InputPlace {
    /// `ends_with_zero`: a zero goes after the bytes, as in a text of C.
    Memory { at: u64, ends_with_zero: bool },
    /// The path of a file, which the program opens itself.
    File(Vec<u8>),
}

/// Where the program gets how many bytes the input has.
pub enum SizePlace {
    Register(usize),
    Memory(u64),
}

pub struct Setup {
    /// Where the bytes go that change, and how many there can be.
    pub input: InputPlace,
    pub longest: usize,
    pub sizes: Vec<SizePlace>,
    /// The addresses of the program and its libraries. New code in any of them is worth an input.
    pub code: Vec<Range<u64>>,
    /// The function ends when it goes there.
    pub end: u64,
    /// Two runs with the same number do the same.
    pub random: u64,
}
