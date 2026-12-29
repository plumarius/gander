# The arguments after the fourth one, as MSVC and GCC put them on the stack.
.intel_syntax noprefix
.text
# void take(int, int, int, int, int, const char *, long long)
.globl "?take@@YAXHHHHHPEBD_J@Z"
"?take@@YAXHHHHHPEBD_J@Z": ret

# take(..., -1, 0, 0), over the values of the call before it: take(..., 0x3f, text, 7)
.globl numbers
numbers:
  push rdi
  sub rsp, 0x40
  xor edi, edi
  mov qword ptr [rsp + 0x30], 7
  mov qword ptr [rsp + 0x28], offset text
  mov dword ptr [rsp + 0x20], 0x3f
  call "?take@@YAXHHHHHPEBD_J@Z"
  and qword ptr [rsp + 0x30], rdi
  and qword ptr [rsp + 0x28], 0
  or dword ptr [rsp + 0x20], -1
  call "?take@@YAXHHHHHPEBD_J@Z"
  add rsp, 0x40
  pop rdi
  ret

# take(..., number, pointer[1], pointer[2])
.globl pushed
pushed:
  sub rsp, 8
  push qword ptr [rcx + 0x10]
  push qword ptr [rcx + 8]
  push rdx
  sub rsp, 0x20
  call "?take@@YAXHHHHHPEBD_J@Z"
  add rsp, 0x40
  ret

# On both paths the last one is 5, and the fifth one is 1 or 2.
.globl paths
paths:
  sub rsp, 0x38
  mov qword ptr [rsp + 0x28], 0
  test ecx, ecx
  je 1f
  mov dword ptr [rsp + 0x20], 1
  mov qword ptr [rsp + 0x30], 5
  jmp 2f
1:
  mov dword ptr [rsp + 0x20], 2
  mov qword ptr [rsp + 0x30], 5
2:
  call "?take@@YAXHHHHHPEBD_J@Z"
  add rsp, 0x38
  ret

# Each one is different when the call comes: one more, only its first half, and with another second half.
.globl changed
changed:
  sub rsp, 0x38
  mov dword ptr [rsp + 0x20], 1
  add dword ptr [rsp + 0x20], ecx
  mov dword ptr [rsp + 0x28], 2
  mov dword ptr [rsp + 0x2c], 3
  mov qword ptr [rsp + 0x30], rdx
  mov dword ptr [rsp + 0x34], 4
  call "?take@@YAXHHHHHPEBD_J@Z"
  add rsp, 0x38
  ret

# `rep stosq` puts 0 over the 5.
.globl cleared
cleared:
  push rdi
  sub rsp, 0x40
  mov qword ptr [rsp + 0x30], 5
  lea rdi, [rsp + 0x20]
  mov ecx, 4
  xor eax, eax
  rep stosq
  call "?take@@YAXHHHHHPEBD_J@Z"
  add rsp, 0x40
  pop rdi
  ret

# To read half of a value changes nothing: the last one is the second argument.
.globl halves
halves:
  sub rsp, 0x38
  mov qword ptr [rsp + 0x30], rdx
  mov eax, dword ptr [rsp + 0x34]
  mov qword ptr [rsp + 0x28], 0
  mov dword ptr [rsp + 0x20], eax
  call "?take@@YAXHHHHHPEBD_J@Z"
  add rsp, 0x38
  ret

# One path writes the last one in two halves.
.globl both
both:
  sub rsp, 0x38
  test ecx, ecx
  je 1f
  mov dword ptr [rsp + 0x30], 0
  mov dword ptr [rsp + 0x34], 1
  jmp 2f
1:
  mov qword ptr [rsp + 0x30], 0
2:
  call "?take@@YAXHHHHHPEBD_J@Z"
  add rsp, 0x38
  ret

# take(..., 1, 0, 2), where the return address is already below the arguments.
.globl jumps
jumps:
  mov dword ptr [rsp + 0x28], 1
  mov qword ptr [rsp + 0x30], 0
  mov qword ptr [rsp + 0x38], 2
  jmp "?take@@YAXHHHHHPEBD_J@Z"

# The variable that it pushes is above another one that has its address in a register: take(..., 0, 0, variable)
.globl near
near:
  sub rsp, 0x18
  mov qword ptr [rsp + 0x10], rdx
  lea rcx, [rsp + 8]
  push qword ptr [rsp + 0x10]
  push 0
  push 0
  sub rsp, 0x20
  call "?take@@YAXHHHHHPEBD_J@Z"
  add rsp, 0x50
  ret

# void draw(int, int, int, int, float), and it gets 1.0f
.globl "?draw@@YAXHHHHM@Z"
"?draw@@YAXHHHHM@Z": ret
.globl floats
floats:
  sub rsp, 0x28
  mov dword ptr [rsp + 0x20], 0x3f800000
  call "?draw@@YAXHHHHM@Z"
  add rsp, 0x28
  ret

.section .rdata,"dr"
text: .asciz "text"
