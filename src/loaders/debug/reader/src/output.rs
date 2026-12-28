use std::collections::HashMap;

/// No file, or no name.
pub const NONE: u32 = u32::MAX;

/// A size that the file does not give, for example because the type is only announced.
pub const NO_SIZE: u64 = u64::MAX;

pub struct Function { pub name: u32, pub file: u32, pub line: u32, pub first_range: u32, pub ranges: u32, pub returns: u32, pub variadic: u32 }
#[derive(Clone, Copy, PartialEq)]
pub struct Type { pub kind: u32, pub name: u32, pub size: u64, pub of: u32, pub first_child: u32, pub children: u32, pub extra: u32, pub file: u32, pub line: u32 }
#[derive(Clone, Copy, PartialEq)]
pub struct Child { pub name: u32, pub of: u32, pub value: i64, pub bit_offset: u32, pub bit_size: u32, pub kind: u32 }
pub struct Variable { pub function: u32, pub name: u32, pub of: u32, pub role: u32, pub first_location: u32, pub locations: u32, pub first_range: u32, pub ranges: u32 }
/// The meaning of the numbers depends on the kind, in places.rs.
#[derive(Clone, Copy)]
pub struct Place { pub kind: u32, pub register: u32, pub value: i64 }
#[derive(Clone, Copy)]
pub struct Location { pub start: u64, pub end: u64, pub place: Place }
/// `returns_to` is the address after the call.
pub struct Call { pub returns_to: u64, pub first_argument: u32, pub arguments: u32 }
/// What a call gives to a function, in a register or as a parameter that the compiler took away. Without any of them, it is the address of the function.
pub struct Argument { pub register: u32, pub parameter: u32, pub place: Place }
/// Some bytes of a variable that is in several places.
pub struct Piece { pub size: u32, pub place: Place }

/// A place in the source, for the code from this address up to the next row. A row without a file ends the code.
#[derive(Clone, Copy, PartialEq)]
pub struct Row { pub address: u64, pub file: u32, pub line: u32 }

/// A name in a PDB. The place is in a section, and the first section is 1.
pub struct Symbol { pub name: u32, pub section: u32, pub offset: u32, pub is_function: u32 }

/// The tables that TypeScript reads. All numbers are little endian.
#[derive(Default)]
pub struct Output {
    pub functions: Vec<Function>,
    pub ranges: Vec<(u64, u64)>,
    pub rows: Vec<Row>,
    pub types: Vec<Type>,
    pub children: Vec<Child>,
    pub variables: Vec<Variable>,
    pub locations: Vec<Location>,
    pub pieces: Vec<Piece>,
    pub calls: Vec<Call>,
    pub arguments: Vec<Argument>,
    /// The folder and the name of each .dwo file that is missing.
    pub split_files: Vec<(u32, u32)>,
    pub symbols: Vec<Symbol>,
    /// Expressions and values. For a PDB, its GUID and its age.
    bytes: Vec<u8>,
    text: Vec<u8>,
    /// The start of each string, and at the end the end of the last one.
    starts: Vec<u32>,
    known: HashMap<Vec<u8>, u32>,
    problems: Vec<u32>,
}

impl Output {
    /// The number of a string. Equal strings have the same one.
    pub fn string(&mut self, text: &[u8]) -> u32 {
        if let Some(&index) = self.known.get(text) { return index }
        let index = self.starts.len() as u32;
        self.starts.push(self.text.len() as u32);
        self.text.extend(text);
        self.known.insert(text.to_vec(), index);
        index
    }

    /// Where the bytes are in the table, and how many there are.
    pub fn keep(&mut self, bytes: &[u8]) -> (i64, u32) {
        let start = self.bytes.len() as i64;
        self.bytes.extend(bytes);
        (start, bytes.len() as u32)
    }

    pub fn problem(&mut self, text: String) {
        let index = self.string(text.as_bytes());
        self.problems.push(index);
    }

    /// The tables, in the order of `Tables` in ../../tables.ts.
    pub fn finish(mut self) -> *const u32 {
        self.known = HashMap::new();
        self.starts.push(self.text.len() as u32);
        // The ones without a function first, and then those of each function together, in the order of the source.
        self.variables.sort_by_key(|variable| variable.function.wrapping_add(1));
        self.calls.sort_by_key(|call| call.returns_to);
        let tables = [
            words(self.functions, |f| [f.name, f.file, f.line, f.first_range, f.ranges, f.returns, f.variadic]),
            words(self.ranges, |&(start, end)| [low(start), high(start), low(end), high(end)]),
            words(self.rows, |row| [low(row.address), high(row.address), row.file, row.line]),
            words(self.types, |t| [t.kind, t.name, low(t.size), high(t.size), t.of, t.first_child, t.children, t.extra, t.file, t.line]),
            words(self.children, |c| [c.name, c.of, low(c.value as u64), high(c.value as u64), c.bit_offset, c.bit_size, c.kind]),
            words(self.variables, |v| [v.function, v.name, v.of, v.role, v.first_location, v.locations, v.first_range, v.ranges]),
            words(self.locations, |l| [low(l.start), high(l.start), low(l.end), high(l.end), low(l.place.value as u64), high(l.place.value as u64), l.place.kind, l.place.register]),
            words(self.pieces, |p| [p.size, 0, 0, 0, low(p.place.value as u64), high(p.place.value as u64), p.place.kind, p.place.register]),
            words(self.calls, |c| [low(c.returns_to), high(c.returns_to), c.first_argument, c.arguments]),
            words(self.arguments, |a| [a.register, a.parameter, 0, 0, low(a.place.value as u64), high(a.place.value as u64), a.place.kind, a.place.register]),
            self.bytes,
            self.text,
            words(self.starts, |&start| [start]),
            words(self.problems, |&problem| [problem]),
            words(self.split_files, |&(folder, name)| [folder, name]),
            words(self.symbols, |s| [s.name, s.section, s.offset, s.is_function]),
        ];
        let places = tables.map(|table| { let table = table.leak(); [table.as_ptr() as u32, table.len() as u32] });
        Box::leak(Box::new(places)).as_flattened().as_ptr()
    }
}

fn low(value: u64) -> u32 { value as u32 }
fn high(value: u64) -> u32 { (value >> 32) as u32 }

/// It takes the rows, so that only one table at a time is in the memory twice.
fn words<T, const N: usize>(rows: Vec<T>, fields: impl Fn(&T) -> [u32; N]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(rows.len() * N * 4);
    for row in &rows { for field in fields(row) { bytes.extend(field.to_le_bytes()) } }
    bytes
}
