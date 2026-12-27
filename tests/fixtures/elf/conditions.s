/* zig cc -target x86_64-linux-gnu.2.34 -shared -nostdlib conditions.s -o conditions.so */
.intel_syntax noprefix
.macro function name
.globl \name
.type \name, @function
\name:
.endm
.macro end name
.size \name, . - \name
.endm

function signs
  cmp edi, -1
  je 1f
  cmp rsi, rdx
  jl 1f
  jae 1f
  cmp byte ptr [rdi + rcx*2 + 1], 0x2f
  ja 1f
  test r8d, r8d
  jle 1f
  test sil, 4
  jne 1f
1: ret
end signs

/* The registers can change after the comparison, and a result can stay or not. */
function results
  mov rax, rdi
  sub rax, rsi
  jne 1f
  sub rdi, rsi
  jb 1f
  cmp rsi, rdx
  mov rsi, qword ptr [rcx]
  je 1f
  dec dword ptr [rcx]
  js 1f
  dec r8d
  jb 1f
  call other@PLT
  je 1f
1: ret
end results

/* A computation of 4 bytes loses what does not fit. */
function widths
  movzx eax, byte ptr [rdi]
  shl eax, 5
  sub eax, 3
  cmp rax, rsi
  je 1f
  movsx ecx, byte ptr [rdi + 1]
  cmp ecx, 7
  je 1f
  lea r8, [rsi + rdx*8]
  mov r9d, r8d
  cmp r9, rdx
  je 1f
  mov eax, 60
  syscall
  cmp rax, 60
  je 1f
1: ret
end widths

/* The second jump is in a block of its own. */
function twice
  cmp edi, 10
  ja 1f
  je 1f
2: dec edi
  jne 2b
  jmp 3f
1: cmp esi, 1
3: jne 2b
  ret
end twice

/* It gives rdi to `second`, and never uses rdx itself. */
function first
  push rbx
  mov rbx, rsi
  call second
  add rax, rbx
  pop rbx
  ret
end first

.type second, @function
second:
  xor eax, eax
  test rdi, rdi
  je 1f
  mov rax, qword ptr [rdi]
1: ret
.size second, . - second

.type logs, @function
logs:
  test al, al
  je 1f
  movaps xmmword ptr [rsp - 0x18], xmm0
1: mov qword ptr [rsp - 0x40], rsi
  mov qword ptr [rsp - 0x38], rdx
  mov qword ptr [rsp - 0x30], rcx
  mov qword ptr [rsp - 0x28], r8
  mov qword ptr [rsp - 0x20], r9
  mov rax, rdi
  ret
.size logs, . - logs

function calls
  push rbx
  sub rsp, 0x10
  mov rbx, rdi
  lea rsi, [rdi + rsi*4]
  call first
  mov rdi, rax
  mov esi, 0x20
  call first
  mov dword ptr [rsp + 8], 5
  lea rdi, [rsp + 8]
  call second
  lea rdi, [rip + text]
  mov esi, 1
  xor eax, eax
  call logs
  add rsp, 0x10
  mov rdi, rbx
  pop rbx
  jmp second
end calls

/* Without optimization: the loop moves the pointer that is on the stack. */
function moves
  push rbp
  mov rbp, rsp
  mov qword ptr [rbp - 8], rdi
1: mov rax, qword ptr [rbp - 8]
  movzx eax, byte ptr [rax]
  test al, al
  je 2f
  add qword ptr [rbp - 8], 1
  jmp 1b
2: pop rbp
  ret
end moves

/* The same bytes with a sign and without one. */
function extended
  movzx eax, byte ptr [rdi]
  test al, al
  js 1f
  movsx ecx, al
  cmp ecx, -1
  je 1f
  movsx eax, sil
  cmp al, 0xff
  je 1f
  mov edi, eax
  cmp edi, 5
  je 1f
  mov eax, edx
  xor al, al
  cmp eax, 0x1200
  je 1f
1: ret
end extended

.type either, @function
either:
  test rdi, rdi
  je nothing
  cmp rdi, 1
  sbb eax, eax
  add eax, dword ptr [rsi + rdx*4]
  ret
.size either, . - either

.type nothing, @function
nothing:
  xor eax, eax
  ret
.size nothing, . - nothing

function formats
  push rbx
  mov rbx, rdi
  lea rsi, [rip + .Linput]
  lea rdx, [rbx + 8]
  lea rcx, [rbx + 16]
  xor eax, eax
  call sscanf@PLT
  mov rdi, rbx
  mov esi, 2
  mov edx, 3
  call either
  pop rbx
  ret
end formats

.section .rodata
.Linput: .asciz "%*d %f %[^,]"
text: .asciz "%d of them"
.section .note.GNU-stack,"",@progbits
