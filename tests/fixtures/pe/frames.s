# What is easier to say in assembly: the rules of the stack that compilers rarely write in a small program, and the load configuration.
.intel_syntax noprefix
.text

# A part that is away from its function, with the stack of it. The compiler of Microsoft writes these records, and clang does not.
.globl split
.def split; .scl 2; .type 32; .endef
split:
  push rbx
  push r12
  sub rsp, 40
split_body:
  mov rbx, rcx
  test ecx, ecx
  js split_rare
split_back:
  lea eax, [rbx + 1]
  add rsp, 40
  pop r12
  pop rbx
  ret
split_end:

# rbp has the place of the frame, and the function leaves with a jump.
.globl framed
.def framed; .scl 2; .type 32; .endef
.seh_proc framed
framed:
  push rbp
  .seh_pushreg rbp
  sub rsp, 64
  .seh_stackalloc 64
  lea rbp, [rsp + 32]
  .seh_setframe rbp, 32
  .seh_endprologue
  mov eax, ecx
  add rax, 15
  and rax, -16
  sub rsp, rax
  mov [rbp + 8], rsp
  lea rsp, [rbp + 32]
  pop rbp
  jmp split
  .seh_endproc

.seh_proc other
other:
  push rsi
  .seh_pushreg rsi
  sub rsp, 32
  .seh_stackalloc 32
  .seh_endprologue
  call split
  add rsp, 32
  pop rsi
  ret
  .seh_endproc

split_rare:
  neg ebx
  mov r12d, ebx
  jmp split_back
split_rare_end:

.section .xdata,"dr"
.p2align 2
split_rules: # version 1, 3 steps: 40 bytes, r12 and rbx
  .byte 1, split_body - split, 3, 0
  .byte split_body - split, 0x42, 3, 0xc0, 1, 0x30, 0, 0
split_rare_rules: # it continues split
  .byte 0x21, 0, 0, 0
  .rva split, split_end, split_rules
.section .pdata,"dr"
.p2align 2
  .rva split, split_end, split_rules
  .rva split_rare, split_rare_end, split_rare_rules

# It says which functions a pointer can reach.
.section .rdata,"dr"
.p2align 3
.globl _load_config_used
_load_config_used:
  .long 0x94
  .zero 108
  .quad check_pointer, __guard_dispatch_icall_fptr, __guard_fids_table, __guard_fids_count
  .long __guard_flags, 0
