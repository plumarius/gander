//! Reads DWARF and PDB for gander, as WebAssembly. TypeScript gives the bytes of each section, calls `read`,
//! and copies the tables of the result out of the memory. `../readModule.ts` is the other side.
mod attributes;
mod calls;
mod dwarf;
mod entities;
mod functions;
mod lines;
mod output;
mod pdb;
mod places;
mod shared;
mod split;
mod types;
mod unit;
mod variables;

use output::Output;
use std::cell::RefCell;

/// The sections in the order that TypeScript uses.
const SECTIONS: [&str; 17] = [
    ".debug_info", ".debug_abbrev", ".debug_str", ".debug_line", ".debug_line_str", ".debug_str_offsets",
    ".debug_addr", ".debug_ranges", ".debug_rnglists", ".debug_aranges", ".debug_types", ".debug_loc", ".debug_loclists",
    ".debug_cu_index", ".debug_tu_index", ".debug_macinfo", ".debug_macro",
];

type Sections = [Vec<u8>; SECTIONS.len()];

#[derive(Default)]
struct Input {
    /// The program, and then its .dwo and .dwp files.
    files: Vec<Sections>,
    /// Pairs of the start and the end of each range of code.
    code: Vec<u8>,
    pdb: Vec<u8>,
}

thread_local! {
    static INPUT: RefCell<Input> = RefCell::default();
}

/// Gives the place where the bytes of a section of a file go.
#[unsafe(no_mangle)]
pub extern "C" fn allocate(file: usize, section: usize, size: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|Input { files, .. }| {
        if files.len() <= file { files.resize_with(file + 1, Sections::default) }
        files[file][section] = vec![0; size];
        files[file][section].as_mut_ptr()
    })
}

/// Gives the place where the ranges of code go.
#[unsafe(no_mangle)]
pub extern "C" fn allocate_code(size: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        input.code = vec![0; size];
        input.code.as_mut_ptr()
    })
}

/// Gives the place where the bytes of a PDB go.
#[unsafe(no_mangle)]
pub extern "C" fn allocate_pdb(size: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        input.pdb = vec![0; size];
        input.pdb.as_mut_ptr()
    })
}

/// Reads the PDB. The result is like the one of `read`.
#[unsafe(no_mangle)]
pub extern "C" fn read_pdb() -> *const u32 {
    let mut output = Output::default();
    if let Err(error) = pdb::read(&INPUT.take().pdb, &mut output) { output.problem(format!("{error:#}")) }
    output.finish()
}

/// Reads the DWARF. The result is a list of tables, each one with its place and its size in bytes.
#[unsafe(no_mangle)]
pub extern "C" fn read() -> *const u32 {
    let Input { files, code, .. } = INPUT.take();
    let mut output = Output::default();
    {
        let code = code.chunks_exact(8).map(|bytes| u64::from_le_bytes(bytes.try_into().unwrap())).collect::<Vec<_>>();
        let files = files.iter().map(|sections| dwarf::File { sections }).collect::<Vec<_>>();
        if let [program, split @ ..] = &files[..] { dwarf::read(program, split, &code, &mut output) }
    }
    drop(files); // the tables need its memory
    output.finish()
}
