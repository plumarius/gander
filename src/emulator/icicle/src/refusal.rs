//! Why a system call does not do what the program asks for.
use crate::memory::Fault;

#[derive(Clone, Copy, PartialEq)]
pub enum Refusal {
    /// What Linux answers, as a negative number.
    Error(i64),
    /// gander does not know what Linux would do, so the program stops there.
    Unknown,
    Fault(Fault),
}

pub type Result<T> = std::result::Result<T, Refusal>;

pub const NOT_FOUND: Refusal = Refusal::Error(-2);
pub const BAD_DESCRIPTOR: Refusal = Refusal::Error(-9);
pub const NO_MEMORY: Refusal = Refusal::Error(-12);
pub const NO_ACCESS: Refusal = Refusal::Error(-13);
pub const BAD_ADDRESS: Refusal = Refusal::Error(-14);
pub const EXISTS: Refusal = Refusal::Error(-17);
pub const NOT_A_FOLDER: Refusal = Refusal::Error(-20);
pub const BAD_ARGUMENT: Refusal = Refusal::Error(-22);
pub const TOO_MANY_OPEN: Refusal = Refusal::Error(-24);
pub const NOT_A_TERMINAL: Refusal = Refusal::Error(-25);
pub const CANNOT_SEEK: Refusal = Refusal::Error(-29);
pub const NO_SUCH_CALL: Refusal = Refusal::Error(-38);

impl From<Fault> for Refusal {
    fn from(fault: Fault) -> Self {
        Self::Fault(fault)
    }
}
