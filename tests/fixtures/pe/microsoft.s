# What only the compiler of Microsoft writes, and clang does not.
.intel_syntax noprefix
.text

# case 5, 7, 10: return 1; case 6, 9: return 2; default: return 0. The compiler of Microsoft writes it like this, with both tables after the code.
.globl choose
.def choose; .scl 2; .type 32; .endef
choose:
  add ecx, -5
  cmp ecx, 5
  ja choose_other
  movsxd rax, ecx
  lea rdx, [rip + __ImageBase]
  movzx eax, byte ptr [rdx + rax + choose_bytes@IMGREL]
  mov ecx, dword ptr [rdx + rax*4 + choose_places@IMGREL]
  add rcx, rdx
  jmp rcx
choose_one:
  mov eax, 1
  ret
choose_two:
  mov eax, 2
  ret
choose_other:
  xor eax, eax
  ret
  nop
choose_places:
  .rva choose_one, choose_two, choose_other
choose_bytes:
  .byte 0, 1, 0, 2, 1, 0

# A frame of more than one page. __chkstk touches its pages, and keeps the arguments.
.globl large
.def large; .scl 2; .type 32; .endef
.seh_proc large
large:
  push rbx
  .seh_pushreg rbx
  mov eax, 0x2000
  call touch_pages
  sub rsp, rax
  .seh_stackalloc 0x2000
  .seh_endprologue
  mov rbx, rcx
  mov eax, dword ptr [rbx + 8]
  add rsp, 0x2000
  pop rbx
  ret
  .seh_endproc

touch_pages:
  lea r10, [rsp + 8]
  sub r10, rax
  mov byte ptr [r10], 0
  ret
