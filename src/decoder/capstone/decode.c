// The part of gander that runs in WebAssembly, on top of Capstone. It decodes a block of code in
// one call and writes records of a fixed size, which decoder.ts reads.
#include <capstone/capstone.h>
#include <stdlib.h>
#include <string.h>

enum Flow { NEXT, JUMP, CONDITIONAL_JUMP, CALL, RETURN, STOP, INVALID };
enum { HAS_TARGET = 1, HAS_MEMORY = 2, WRITES_MEMORY = 4, WRITES_FLAGS = 8, HAS_ACCESS = 16, ASKS_EQUAL = 32 };
// What gander needs to follow a value into a jump table, to know its type, or to join the parts of a text.
enum Operation { OTHER, COPY, LOAD, ADDRESS, ADD, COMPARE_REGISTER, COMPARE_MEMORY, MASK, STORE, ADD_NUMBER, PUSH, POP, LEAVE, SUBTRACT_NUMBER,
  COMPARE_REGISTERS, COMPARE_WITH_MEMORY, XOR_NUMBER, XOR_REGISTER, XOR_MEMORY, OR_NUMBER, OR_REGISTER, ADD_SMALL, PUSH_NUMBER, MULTIPLY };
enum Condition { ANY, BELOW, BELOW_OR_EQUAL, ABOVE_OR_EQUAL, ABOVE, EQUAL, NOT_EQUAL, LESS, LESS_OR_EQUAL, GREATER_OR_EQUAL, GREATER, NEGATIVE, NOT_NEGATIVE };
// What it computes from two values. The last two only change the flags.
enum Operator { NO_OPERATOR, PLUS, MINUS, TIMES, AND, OR, XOR, SHIFT_LEFT, SHIFT_RIGHT, COMPARE, TEST };
enum { NO_REGISTER = 0xff, IN_MEMORY = 0xfe, IS_NUMBER = 0xfd };

typedef struct {
  uint64_t target; // of a direct jump or call
  uint64_t memory; // the fixed address that the instruction reads, writes or computes
  int64_t displacement;
  int64_t immediate;
  uint32_t offset;
  uint16_t writes; // one bit for each general register
  uint8_t size;
  uint8_t flow;
  uint8_t has;
  uint8_t operation;
  uint8_t condition;
  uint8_t width; // bytes that the instruction uses in memory, or of the register that it copies, or compares with a number
  uint8_t to, from, base, index; // general registers, from 0 to 15
  uint8_t scale;
  uint8_t sign_to; // bytes that get the sign of the value that it copies or loads, as in movsx. 0: none
  uint8_t operator, left, right; // each side is a register from 0 to 15, IN_MEMORY or IS_NUMBER
  uint8_t operator_width, result; // result: the register that gets it, or NO_REGISTER
  uint8_t unused;
  int64_t number; // of the side that is IS_NUMBER, with its sign
  uint16_t reads; // like writes. What is in memory needs the ones of its address
  uint8_t unused_too[6];
} Record; // 72 bytes

static csh handle;
static cs_insn *instruction;

static void open(void) {
  if (handle) return;
  if (cs_open(CS_ARCH_X86, CS_MODE_64, &handle)) abort();
  cs_option(handle, CS_OPT_DETAIL, CS_OPT_ON);
  instruction = cs_malloc(handle);
}

// The same number for all parts of a register, such as rax, eax, ax and al.
static uint8_t general(x86_reg reg) {
  switch (reg) {
#define PARTS(n, a, b, c, d) case X86_REG_##a: case X86_REG_##b: case X86_REG_##c: case X86_REG_##d: return n;
    PARTS(0, RAX, EAX, AX, AL) PARTS(1, RCX, ECX, CX, CL) PARTS(2, RDX, EDX, DX, DL) PARTS(3, RBX, EBX, BX, BL)
    PARTS(4, RSP, ESP, SP, SPL) PARTS(5, RBP, EBP, BP, BPL) PARTS(6, RSI, ESI, SI, SIL) PARTS(7, RDI, EDI, DI, DIL)
    PARTS(8, R8, R8D, R8W, R8B) PARTS(9, R9, R9D, R9W, R9B) PARTS(10, R10, R10D, R10W, R10B) PARTS(11, R11, R11D, R11W, R11B)
    PARTS(12, R12, R12D, R12W, R12B) PARTS(13, R13, R13D, R13W, R13B) PARTS(14, R14, R14D, R14W, R14B) PARTS(15, R15, R15D, R15W, R15B)
#undef PARTS
    case X86_REG_AH: return 0; case X86_REG_CH: return 1; case X86_REG_DH: return 2; case X86_REG_BH: return 3;
    default: return NO_REGISTER;
  }
}

static enum Condition condition_of(unsigned id) {
  switch (id) {
    case X86_INS_JB: return BELOW;
    case X86_INS_JBE: return BELOW_OR_EQUAL;
    case X86_INS_JAE: return ABOVE_OR_EQUAL;
    case X86_INS_JA: return ABOVE;
    case X86_INS_JE: return EQUAL;
    case X86_INS_JNE: return NOT_EQUAL;
    case X86_INS_JL: return LESS;
    case X86_INS_JLE: return LESS_OR_EQUAL;
    case X86_INS_JGE: return GREATER_OR_EQUAL;
    case X86_INS_JG: return GREATER;
    case X86_INS_JS: return NEGATIVE;
    case X86_INS_JNS: return NOT_NEGATIVE;
    default: return ANY;
  }
}

static bool asks_equal(unsigned id) {
  switch (id) {
    case X86_INS_JE: case X86_INS_JNE: case X86_INS_SETE: case X86_INS_SETNE: case X86_INS_CMOVE: case X86_INS_CMOVNE: return true;
    default: return false;
  }
}

// A general register whose value starts at its lowest bit: not ah, and not a segment such as ds.
static bool holds_value(const cs_x86_op *op) {
  return op->type == X86_OP_REG && general(op->reg) != NO_REGISTER &&
    op->reg != X86_REG_AH && op->reg != X86_REG_BH && op->reg != X86_REG_CH && op->reg != X86_REG_DH;
}

static enum Operation operation_of(const cs_insn *in, const cs_x86_op *a, const cs_x86_op *b) {
  if (in->id == X86_INS_MOV && a->type == X86_OP_MEM) return b->type == X86_OP_IMM || holds_value(b) ? STORE : OTHER;
  switch (in->id) {
    case X86_INS_MOV: case X86_INS_MOVABS: case X86_INS_MOVZX: case X86_INS_MOVSX: case X86_INS_MOVSXD:
      if (!holds_value(a) || a->size < 4) return OTHER;
      if (b->type == X86_OP_IMM) return ADDRESS;
      return b->type == X86_OP_MEM ? LOAD : holds_value(b) ? COPY : OTHER;
    case X86_INS_LEA:
      if (a->size == 8) return ADDRESS;
      return a->size == 4 && general(b->mem.base) != NO_REGISTER && b->mem.index == X86_REG_INVALID ? ADD_SMALL : OTHER;
    case X86_INS_ADD: case X86_INS_SUB:
      if (a->type == X86_OP_REG && a->size == 8 && b->type == X86_OP_IMM) return ADD_NUMBER;
      // It cannot make an address, but it compares. `writes` says that the register changes.
      if (in->id == X86_INS_SUB && holds_value(a) && b->type == X86_OP_IMM) return COMPARE_REGISTER;
      if (holds_value(a) && b->type == X86_OP_IMM) return ADD_SMALL;
      return in->id == X86_INS_ADD && holds_value(a) && a->size == 8 && holds_value(b) ? ADD : OTHER;
    case X86_INS_CMP:
      if (b->type != X86_OP_IMM) {
        if (holds_value(a) && holds_value(b)) return COMPARE_REGISTERS;
        return holds_value(a) || holds_value(b) ? COMPARE_WITH_MEMORY : OTHER;
      }
      return a->type == X86_OP_MEM ? COMPARE_MEMORY : holds_value(a) ? COMPARE_REGISTER : OTHER;
    case X86_INS_SHL: return holds_value(a) && a->size >= 4 && b->type == X86_OP_IMM ? MULTIPLY : OTHER;
    case X86_INS_AND: return holds_value(a) && b->type == X86_OP_IMM ? MASK : OTHER;
    case X86_INS_XOR:
      if (!holds_value(a)) return OTHER;
      return b->type == X86_OP_IMM ? XOR_NUMBER : b->type == X86_OP_MEM ? XOR_MEMORY : holds_value(b) ? XOR_REGISTER : OTHER;
    case X86_INS_OR:
      if (!holds_value(a)) return OTHER;
      return b->type == X86_OP_IMM ? OR_NUMBER : holds_value(b) ? OR_REGISTER : OTHER;
    default: return OTHER;
  }
}

static enum Operator operator_of(unsigned id) {
  switch (id) {
    case X86_INS_ADD: return PLUS;
    case X86_INS_SUB: return MINUS;
    case X86_INS_IMUL: return TIMES;
    case X86_INS_AND: return AND;
    case X86_INS_OR: return OR;
    case X86_INS_XOR: return XOR;
    case X86_INS_SHL: case X86_INS_SAL: return SHIFT_LEFT;
    case X86_INS_SHR: return SHIFT_RIGHT;
    case X86_INS_CMP: return COMPARE;
    case X86_INS_TEST: return TEST;
    default: return NO_OPERATOR;
  }
}

// Leaves the operator out when a side is something else, such as ah.
static void compute(Record *r, enum Operator operator, const cs_x86_op *left, const cs_x86_op *right) {
  const cs_x86_op *sides[] = { left, right };
  uint8_t found[2];
  for (int i = 0; i < 2; i++) {
    const cs_x86_op *op = sides[i];
    if (op->type == X86_OP_IMM) r->number = op->imm;
    else if (op->type != X86_OP_MEM && !holds_value(op)) return;
    found[i] = op->type == X86_OP_IMM ? IS_NUMBER : op->type == X86_OP_MEM ? IN_MEMORY : general(op->reg);
  }
  r->operator = operator;
  r->left = found[0];
  r->right = found[1];
}

static void describe_operator(const cs_insn *in, Record *r) {
  const cs_x86 *x86 = &in->detail->x86;
  const cs_x86_op *a = &x86->operands[0], *b = &x86->operands[1];
  const cs_x86_op one = { .type = X86_OP_IMM, .imm = in->id == X86_INS_DEC ? -1 : 1 }, zero = { .type = X86_OP_IMM, .imm = 0 };
  r->result = NO_REGISTER;
  if (x86->op_count == 1) {
    if (in->id == X86_INS_INC || in->id == X86_INS_DEC) compute(r, PLUS, a, &one);
    if (in->id == X86_INS_NEG) compute(r, MINUS, &zero, a);
  } else if (x86->op_count == 2) {
    enum Operator operator = operator_of(in->id);
    // `shl eax, cl` only takes some bits of cl.
    bool is_shift = operator == SHIFT_LEFT || operator == SHIFT_RIGHT;
    if (operator != NO_OPERATOR && !(is_shift && b->type != X86_OP_IMM)) compute(r, operator, a, b);
    if (in->id == X86_INS_LEA && a->size == 4 && general(b->mem.base) != NO_REGISTER) {
      const cs_x86_op base = { .type = X86_OP_REG, .reg = b->mem.base }, index = { .type = X86_OP_REG, .reg = b->mem.index }, number = { .type = X86_OP_IMM, .imm = b->mem.disp };
      if (b->mem.index == X86_REG_INVALID) compute(r, PLUS, &base, &number);
      else if (b->mem.scale == 1 && b->mem.disp == 0) compute(r, PLUS, &base, &index);
    }
  } else if (x86->op_count == 3 && in->id == X86_INS_IMUL) compute(r, TIMES, b, &x86->operands[2]);
  if (r->operator == NO_OPERATOR) return;
  r->operator_width = a->size;
  if (r->operator != COMPARE && r->operator != TEST && a->type == X86_OP_REG) r->result = general(a->reg);
}

// Capstone only says that some instructions write memory: it leaves out `movups [rdi], xmm0` and most of AVX.
static bool writes_memory(const cs_insn *in, int operand) {
  const cs_x86 *x86 = &in->detail->x86;
  if (x86->operands[operand].access & CS_AC_WRITE) return true;
  if (operand != 0) return false;
  switch (in->id) {
    case X86_INS_CMP: case X86_INS_TEST: case X86_INS_BT: case X86_INS_NOP: case X86_INS_UD0: case X86_INS_UD1:
    case X86_INS_CMPSB: case X86_INS_CMPSW: case X86_INS_CMPSD: case X86_INS_CMPSQ:
      return false;
    case X86_INS_CMPXCHG8B: case X86_INS_CMPXCHG16B:
    case X86_INS_INC: case X86_INS_DEC: case X86_INS_NEG: case X86_INS_NOT:
    case X86_INS_ROL: case X86_INS_ROR: case X86_INS_RCL: case X86_INS_RCR: case X86_INS_SAL: case X86_INS_SHL: case X86_INS_SAR: case X86_INS_SHR:
    case X86_INS_SETA: case X86_INS_SETAE: case X86_INS_SETB: case X86_INS_SETBE: case X86_INS_SETE: case X86_INS_SETG: case X86_INS_SETGE: case X86_INS_SETL:
    case X86_INS_SETLE: case X86_INS_SETNE: case X86_INS_SETNO: case X86_INS_SETNP: case X86_INS_SETNS: case X86_INS_SETO: case X86_INS_SETP: case X86_INS_SETS:
    case X86_INS_FST: case X86_INS_FSTP: case X86_INS_FIST: case X86_INS_FISTP: case X86_INS_FISTTP: case X86_INS_FBSTP:
    case X86_INS_FNSTCW: case X86_INS_FNSTSW: case X86_INS_FNSTENV: case X86_INS_FNSAVE: case X86_INS_STMXCSR: case X86_INS_VSTMXCSR:
    case X86_INS_FXSAVE: case X86_INS_FXSAVE64: case X86_INS_XSAVE: case X86_INS_XSAVE64: case X86_INS_XSAVEC: case X86_INS_XSAVEC64:
    case X86_INS_XSAVEOPT: case X86_INS_XSAVEOPT64: case X86_INS_XSAVES: case X86_INS_XSAVES64:
    case X86_INS_SGDT: case X86_INS_SIDT: case X86_INS_SLDT: case X86_INS_SMSW: case X86_INS_STR: case X86_INS_VMPTRST:
      return true;
    // With one operand, the others read it, as `div` and `call` do. With more, the first one is the result.
    default: return x86->op_count > 1;
  }
}

// `bts [rdi], rsi` writes one bit, which can be far from [rdi].
static bool is_far_bit(const cs_insn *in) {
  return (in->id == X86_INS_BT || in->id == X86_INS_BTS || in->id == X86_INS_BTR || in->id == X86_INS_BTC) && in->detail->x86.operands[1].type == X86_OP_REG;
}

static void describe_operands(const cs_insn *in, Record *r) {
  const cs_x86 *x86 = &in->detail->x86;
  bool known = true;
  r->to = r->from = r->base = r->index = NO_REGISTER;
  for (int i = 0; i < x86->op_count; i++) {
    const cs_x86_op *op = &x86->operands[i];
    if (op->type == X86_OP_MEM) {
      if (writes_memory(in, i)) r->has |= WRITES_MEMORY;
      r->width = op->size;
      bool used = in->id != X86_INS_LEA && in->id != X86_INS_NOP;
      // A register that is not general, or a segment, makes the address unknown.
      known = op->mem.segment == X86_REG_INVALID && (op->mem.base == X86_REG_INVALID || op->mem.base == X86_REG_RIP || general(op->mem.base) != NO_REGISTER)
        && (op->mem.index == X86_REG_INVALID || general(op->mem.index) != NO_REGISTER) && !is_far_bit(in);
      if (!known) continue;
      r->base = general(op->mem.base);
      r->index = general(op->mem.index);
      r->scale = op->mem.scale;
      r->displacement = op->mem.disp;
      if (used && (r->base != NO_REGISTER || r->index != NO_REGISTER)) r->has |= HAS_ACCESS;
    }
    if (op->type == X86_OP_IMM) r->immediate = op->imm;
  }
  if (x86->op_count == 2) {
    const cs_x86_op *a = &x86->operands[0], *b = &x86->operands[1];
    r->operation = known ? operation_of(in, a, b) : OTHER;
    if (a->type == X86_OP_REG) r->to = general(a->reg);
    if (r->operation == ADD_NUMBER && in->id == X86_INS_SUB) {
      r->operation = SUBTRACT_NUMBER;
      r->immediate = -r->immediate;
    }
    // mov ecx, 0x2000 gives the same value as lea rcx, [0x2000].
    if (r->operation == ADDRESS && b->type == X86_OP_IMM) r->displacement = b->imm;
    if (b->type == X86_OP_REG) r->from = general(b->reg);
    if (r->operation == ADD_SMALL) {
      r->from = b->type == X86_OP_MEM ? r->base : r->to;
      r->immediate = b->type == X86_OP_MEM ? b->mem.disp : (int64_t)((uint64_t)b->imm << (64 - a->size * 8)) >> (64 - a->size * 8);
    }
    if (r->operation == MULTIPLY) {
      r->from = r->to;
      r->immediate = (int64_t)(1ull << (b->imm & (a->size * 8 - 1)));
    }
    if (r->operation == COMPARE_WITH_MEMORY && a->type == X86_OP_MEM) r->to = r->from;
    if (r->operation == COMPARE_REGISTER) r->width = a->size;
    if (r->operation == COPY) r->width = b->size;
    // The compared number has the size of the operand: cmp al, 0xf0 compares with 240.
    if ((r->operation == COMPARE_REGISTER || r->operation == COMPARE_MEMORY) && a->size < 8) r->immediate &= (1ll << (a->size * 8)) - 1;
  } else if (in->id == X86_INS_IMUL && x86->op_count == 3 && holds_value(&x86->operands[0]) && x86->operands[0].size >= 4 && holds_value(&x86->operands[1])) {
    r->operation = MULTIPLY;
    r->to = general(x86->operands[0].reg);
    r->from = general(x86->operands[1].reg);
  } else if (x86->op_count == 1 && x86->operands[0].type == X86_OP_REG) {
    r->from = general(x86->operands[0].reg);
    if (in->id == X86_INS_POP) r->operation = POP;
    if ((in->id == X86_INS_INC || in->id == X86_INS_DEC) && holds_value(&x86->operands[0])) {
      r->operation = x86->operands[0].size == 8 ? ADD_NUMBER : ADD_SMALL;
      r->to = r->from;
      r->immediate = in->id == X86_INS_INC ? 1 : -1;
    }
  }
  if (in->id == X86_INS_PUSH) r->operation = x86->operands[0].type == X86_OP_IMM ? PUSH_NUMBER : PUSH;
  if (in->id == X86_INS_LEAVE) r->operation = LEAVE;
  // cdqe is movsxd rax, eax, but it has no operands.
  if (in->id == X86_INS_CDQE) {
    r->operation = COPY;
    r->to = r->from = 0;
    r->width = 4;
  }
  switch (in->id) {
    case X86_INS_MOVSX: case X86_INS_MOVSXD: r->sign_to = x86->operands[0].size; break;
    case X86_INS_CDQE: r->sign_to = 8; break;
  }
  describe_operator(in, r);
  // Capstone leaves out the result, and that the processor uses rcx and r11 to come back.
  if (in->id == X86_INS_SYSCALL) r->writes |= 1 << 0 | 1 << 1 | 1 << 11;
  if (in->id == X86_INS_INT) r->writes |= 1 << 0;
  cs_regs read, write;
  uint8_t reads, writes;
  if (cs_regs_access(handle, in, read, &reads, write, &writes)) return;
  // `xor eax, eax` and `or eax, -1` give the same for any value, `sbb eax, eax` only needs the carry, and `nop [rax]` does nothing.
  const cs_x86_op *a = &in->detail->x86.operands[0], *b = &in->detail->x86.operands[1];
  bool is_whole = in->detail->x86.op_count == 2 && a->type == X86_OP_REG && a->size >= 4;
  bool is_same = is_whole && b->type == X86_OP_REG && a->reg == b->reg && (in->id == X86_INS_XOR || in->id == X86_INS_SUB || in->id == X86_INS_SBB);
  bool needs_none = in->id == X86_INS_NOP || is_same || (is_whole && in->id == X86_INS_OR && b->type == X86_OP_IMM && b->imm == -1);
  for (int i = 0; i < reads && !needs_none; i++) {
    uint8_t reg = general(read[i]);
    if (reg != NO_REGISTER) r->reads |= 1 << reg;
  }
  for (int i = 0; i < writes; i++) {
    if (write[i] == X86_REG_EFLAGS) r->has |= WRITES_FLAGS;
    uint8_t reg = general(write[i]);
    if (reg != NO_REGISTER) r->writes |= 1 << reg;
  }
}

static enum Flow flow_of(const cs_insn *in) {
  switch (in->id) {
    case X86_INS_JMP: case X86_INS_LJMP: return JUMP;
    case X86_INS_CALL: case X86_INS_LCALL: return CALL;
    case X86_INS_UD0: case X86_INS_UD1: case X86_INS_UD2: case X86_INS_HLT: case X86_INS_INT3: return STOP;
  }
  for (int i = 0; i < in->detail->groups_count; i++) {
    uint8_t group = in->detail->groups[i];
    if (group == CS_GRP_RET || group == CS_GRP_IRET) return RETURN;
    if (group == CS_GRP_JUMP) return CONDITIONAL_JUMP;
  }
  return NEXT;
}

static void describe(const cs_insn *in, Record *r) {
  const cs_x86 *x86 = &in->detail->x86;
  r->flow = flow_of(in);
  r->condition = condition_of(in->id);
  if (asks_equal(in->id)) r->has |= ASKS_EQUAL;
  describe_operands(in, r);
  for (int i = 0; i < x86->op_count; i++) {
    const cs_x86_op *op = &x86->operands[i];
    if (op->type == X86_OP_IMM && (r->flow == JUMP || r->flow == CONDITIONAL_JUMP || r->flow == CALL)) {
      r->target = op->imm;
      r->has |= HAS_TARGET;
    }
    // An address with a segment, such as fs:0x28, belongs to the thread and not to the image.
    if (op->type == X86_OP_MEM && op->mem.segment == X86_REG_INVALID && op->mem.index == X86_REG_INVALID &&
        (op->mem.base == X86_REG_RIP || op->mem.base == X86_REG_INVALID)) {
      r->memory = op->mem.disp + (op->mem.base == X86_REG_RIP ? in->address + in->size : 0);
      r->has |= HAS_MEMORY;
    }
  }
}

// Decodes until the code cannot continue at the next instruction, or `out` is full.
uint32_t decode_block(const uint8_t *code, uint32_t length, uint64_t address, Record *out, uint32_t capacity) {
  open();
  const uint8_t *at = code;
  size_t left = length;
  uint32_t count = 0;
  while (left && count < capacity) {
    Record *r = &out[count++];
    memset(r, 0, sizeof *r);
    r->offset = (uint32_t)(at - code);
    if (!cs_disasm_iter(handle, &at, &left, &address, instruction)) {
      r->flow = INVALID;
      break;
    }
    r->size = instruction->size;
    describe(instruction, r);
    if (r->flow == JUMP || r->flow == RETURN || r->flow == STOP) break;
  }
  return count;
}

// Writes the name and the operands of one instruction, each with a zero byte at the end.
void format(const uint8_t *code, uint32_t length, uint64_t address, char *out) {
  open();
  size_t left = length;
  out[0] = out[1] = 0;
  if (!cs_disasm_iter(handle, &code, &left, &address, instruction)) return;
  strcpy(out, instruction->mnemonic);
  strcpy(out + strlen(out) + 1, instruction->op_str);
}
