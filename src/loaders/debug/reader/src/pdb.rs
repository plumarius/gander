use crate::output::{Output, Symbol};
use ms_pdb::Pdb;
use ms_pdb::dbi::optional_dbg::OptionalDebugStream;
use ms_pdb::syms::{SymData, SymIter};

/// The names that the linker gives to addresses, which a public PDB has too.
pub fn read(bytes: &[u8], output: &mut Output) -> anyhow::Result<()> {
    let pdb = Pdb::open_from_random_file(bytes)?;
    let header = pdb.dbi_header();
    // The GUID of a public PDB is the one of the full PDB. The age of the information stream can be another one.
    output.keep(&pdb.pdbi().binding_key().guid.to_bytes_le());
    output.keep(&header.age.get().to_le_bytes());
    if pdb.optional_debug_stream(OptionalDebugStream::OMAP_FROM_SRC_DATA)?.is_some() {
        anyhow::bail!("a tool moved the code after the linker, and gander does not read where it went");
    }
    let records = pdb.read_stream_to_vec(header.sym_record_stream()?)?;
    let mut symbols = SymIter::new(&records);
    for symbol in symbols.by_ref() {
        if let Ok(SymData::Pub(public)) = SymData::parse(symbol.kind, symbol.data) {
            let name = output.string(public.name);
            let place = public.fixed.offset_segment;
            output.symbols.push(Symbol { name, section: place.segment().into(), offset: place.offset(), is_function: (public.fixed.flags.get() >> 1) & 1 });
        }
    }
    // The iterator stops without an error at a damaged record.
    if symbols.rest().len() > 0 { output.problem(format!("{} bytes of the names cannot be read", symbols.rest().len())) }
    Ok(())
}
