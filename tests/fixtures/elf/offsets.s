# clang --target=x86_64-linux-gnu -c -o offsets.o offsets.s && ld.lld -shared -s -o offsets.so offsets.o; rm offsets.o
# Each function uses a place at 0x28 from a register in another way.
.intel_syntax noprefix
.macro start name
.globl \name
.type \name, @function
\name:
.endm

start reads
  mov eax, dword ptr [rdi + 0x28]
  cmp byte ptr [rdi + rcx*2 + 0x28], 0
  ret
start writes
  movups xmmword ptr [rdi + 0x20], xmm0 # from 0x20 to 0x2f
  inc dword ptr [rdi + 0x28]
  ret
start others
  lea rax, [rdi + 0x28]
  add rsi, 0x28
  ret
start near
  mov qword ptr [rdi + 0x20], 0 # to 0x27
  mov eax, dword ptr [rdi + 0x2c]
  mov eax, dword ptr [rip + 0x28]
  mov eax, 0x28
  ret
start before
  mov rax, qword ptr [rdi - 0x28]
  ret
# rbp is the stack here, and not in the function after it.
start on_stack
  push rbp
  mov rbp, rsp
  mov rax, qword ptr [rbp + 0x28]
  sub rsp, 0x40
  mov qword ptr [rsp + 0x28], rax
  add rsp, 0x40
  pop rbp
  ret
start free_register
  mov rax, qword ptr [rbp + 0x28]
  ret
# An offset that does not fit in one byte.
start far
  mov eax, dword ptr [rdi + 0x400]
  mov rax, qword ptr [rdi + 0x3fc]
  vmovups zmm0, zmmword ptr [rdi + 0x400] # one byte, 0x10 times 64
  vmovups zmmword ptr [rsp + 0x400], zmm0
  sub rdi, -0x400
  mov eax, 0x400
  ret
start far_on_stack
  push rbp
  mov rbp, rsp
  mov rax, qword ptr [rbp + 0x400]
  pop rbp
  ret
start far_free_register
  mov rax, qword ptr [rbp + 0x400]
  ret
