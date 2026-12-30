//! What the program has when it opens something.

/// How a file is open, as the program says it to `open`.
const ACCESS: u64 = 3;
const ONLY_READS: u64 = 0;
const ONLY_WRITES: u64 = 1;
pub const READS_AND_WRITES: u64 = 2;

/// What a descriptor is of. The input and the output are a terminal.
#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Input,
    Output,
    File(u64),
}

/// What `open` makes. All the descriptors that `dup` makes from the first one have it, so they have one position.
#[derive(Clone, Copy)]
pub struct Opened {
    pub kind: Kind,
    pub position: u64,
    pub flags: u64,
}

impl Opened {
    pub fn can_read(&self) -> bool {
        self.flags & ACCESS != ONLY_WRITES
    }

    pub fn can_write(&self) -> bool {
        self.flags & ACCESS != ONLY_READS
    }
}
