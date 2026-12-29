# A program that never moves, with addresses that look like text, and the types of C++ classes as gcc writes them.
#   clang --target=x86_64-linux-gnu -c -o t.o pointer-text.s
#   ld.lld -static -s -z separate-code --image-base=0x400000 -Ttext=0x414020 --section-start=.rodata=0x612000 --section-start=.bss=0x624000 --section-start=.data=0x640000 -o pointer-text t.o; rm t.o
.intel_syntax noprefix
.globl _start
_start:
  .cfi_startproc
  .cfi_personality 0x9b, DW.ref.handler
  lea rcx, [rip + table + 16]
  lea rdx, [rip + pair]
  lea rsi, [rip + single]
  lea rdi, [rip + one_function]
  lea r8, [rip + abc]
  lea r9, [rip + long_text]
  lea r10, [rip + short_names]
  lea r11, [rip + before_code]
  lea rax, [rip + after_text]
  lea rdx, [rip + dotted]
  lea rdi, [rip + format]
  mov esi, 5
  call show
  ret
  .cfi_endproc
handler: mov eax, 3
  ret
show: mov eax, 5
  ret
.org 0x121
letters: mov eax, 4
  ret
.org 0x140                    # 0x414160 is "`AA"
area: mov eax, 1
  ret
.org 0x150                    # 0x414170 is "pAA"
sides: mov eax, 2
  ret

.section .rodata, "a"
long_text: .asciz "a text"
.balign 8
.quad 0
abc: .asciz "abc"             # also 0x636261, which is in .bss
.balign 8
.quad 0
pair: .quad words, words + 4  # 0x612240 is "@\"a", and 0x612244 is "D\"a"
.quad 0
single: .quad words           # with something that is not a letter
.quad 0
one_function: .quad letters   # 0x414141 is "AAA"
.quad 0
short_names: .quad 0x626261, 0x636261 # "abb" and "abc", also in .bss
.quad 0
before_code: .quad 0x626163, sides + 1 # "cab", also in .bss, and a place in the code
.quad 0
before_text: .asciz "%d %d-\n"
after_text: .quad 0x626225     # "%bb", also in .bss
.quad 0
.balign 8
dotted: .quad 0x62612e        # ".ab", also in .bss
.quad 0
.quad words
format: .quad 0x626425        # "%db", also in .bss, and next to a pointer
.quad 0
shape_name: .asciz "5Shape"
kind_name: .asciz "N10__cxxabiv117__class_type_infoE"
.balign 8
kind: .quad 0, kind_name
kind_table: .quad 0, kind, area
shape: .quad kind_table + 16, shape_name
table: .quad 0, shape, area, sides
.quad 0
.org 0x240
words: .asciz "one"
.asciz "two"

.data
.quad 0
.quad shape                   # DW.ref._ZTI5Shape
DW.ref.handler: .quad handler

.bss
.zero 0x13000
