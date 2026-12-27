//! The registers that the client sees, with the names and the numbers that GDB uses.
use icicle_vm::{
    cpu::{Cpu, ValueSource},
    x86,
};

/// The name for GDB, and the one in the descriptions of Ghidra.
const REGISTERS: [(&str, &str); 20] = [
    ("rax", "RAX"), ("rbx", "RBX"), ("rcx", "RCX"), ("rdx", "RDX"), ("rsi", "RSI"), ("rdi", "RDI"), ("rbp", "RBP"), ("rsp", "RSP"),
    ("r8", "R8"), ("r9", "R9"), ("r10", "R10"), ("r11", "R11"), ("r12", "R12"), ("r13", "R13"), ("r14", "R14"), ("r15", "R15"),
    ("rip", "RIP"), ("eflags", ""), ("fs_base", "FS_OFFSET"), ("gs_base", "GS_OFFSET"),
];
const RIP: usize = 16;
const EFLAGS: usize = 17;
const VECTORS: usize = 16;

/// The XML that says which registers there are. Their numbers are their order.
pub fn describe() -> String {
    let general = REGISTERS.iter().enumerate().map(|(i, (name, _))| {
        let (bits, kind) = match i {
            RIP => (64, "code_ptr"),
            EFLAGS => (32, "int32"),
            _ => (64, "int64"),
        };
        format!(r#"<reg name="{name}" bitsize="{bits}" type="{kind}"/>"#)
    });
    let vectors = (0..2 * VECTORS).map(|i| format!(r#"<reg name="{}" bitsize="128" type="uint128"/>"#, vector_name(i).0));
    let all: String = general.chain(vectors).collect();
    format!(r#"<?xml version="1.0"?><target><architecture>i386:x86-64</architecture><feature name="org.gnu.gdb.i386.core">{all}</feature></target>"#)
}

/// First the low 16 bytes of each one, and then the high ones. The name for GDB, and the one in the descriptions of Ghidra.
fn vector_name(number: usize) -> (String, String) {
    match number.checked_sub(VECTORS) {
        None => (format!("xmm{number}"), format!("XMM{number}")),
        Some(high) => (format!("ymm{high}h"), format!("YMM{high}_H")),
    }
}

pub fn read_all(cpu: &mut Cpu) -> Vec<Vec<u8>> {
    (0..REGISTERS.len() + 2 * VECTORS).map(|number| read(cpu, number)).collect()
}

fn read(cpu: &mut Cpu, number: usize) -> Vec<u8> {
    match number {
        RIP => cpu.read_pc().to_le_bytes().into(),
        EFLAGS => x86::eflags(cpu).to_le_bytes().into(),
        _ if number < REGISTERS.len() => cpu.read_var::<u64>(find(cpu, REGISTERS[number].1)).to_le_bytes().into(),
        _ => cpu.read_var::<u128>(find(cpu, &vector_name(number - REGISTERS.len()).1)).to_le_bytes().into(),
    }
}

/// false: there is no such register, or the value has another size.
pub fn write(cpu: &mut Cpu, number: usize, value: &[u8]) -> bool {
    if number >= REGISTERS.len() + 2 * VECTORS || value.len() != read(cpu, number).len() {
        return false;
    }
    let mut bytes = [0; 16];
    bytes[..value.len()].copy_from_slice(value);
    let value = u128::from_le_bytes(bytes);
    match number {
        RIP => cpu.write_pc(value as u64),
        EFLAGS => x86::set_eflags(cpu, value as u32),
        _ if number < REGISTERS.len() => cpu.write_var(find(cpu, REGISTERS[number].1), value as u64),
        _ => cpu.write_var(find(cpu, &vector_name(number - REGISTERS.len()).1), value),
    }
    true
}

/// Says where the thread is that runs.
pub fn set_thread(cpu: &mut Cpu, at: u64) {
    cpu.write_var(find(cpu, "FS_OFFSET"), at);
}

fn find(cpu: &Cpu, name: &str) -> pcode::VarNode {
    cpu.arch.sleigh.get_varnode(name).expect("Ghidra describes the register")
}
