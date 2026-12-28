# 002: heap overflow in `dwmcore.dll`

| | |
|---|---|
| Bug | CVE-2024-30051: a program can write after the end of a buffer of the Desktop Window Manager |
| Builds | 10.0.22621.3527 (KB5036980, April 2024) -> 10.0.22621.3593 (KB5037771, May 2024) |
| Changed functions | 177, and 98 have a new flag |
| The fix is in | `CCommandBuffer::Initialize`, place 3 |

## The list

```sh
gander changes old/dwmcore.dll new/dwmcore.dll
```

98 functions with a new flag are too many to read. But they only have three flags:

| Flag | Changed functions | Which ones |
|---|---|---|
| `Feature_704565565` | 1 | `~CConditionalExpression` |
| `Feature_2986246461` | 3 | `CCommandBuffer::Initialize`, and two of `CPrimitiveGroup` |
| `Feature_1849091389` | 94 | most are of expressions, such as `CExpressionValueStack::Add` |

gander puts the flags that few functions have first. So the fix is before the 94 functions of the other change. An update with many small flags would have more functions before it.

## The bug

`CCommandBuffer::Initialize` copies commands of 0x90 bytes each. The old code makes room for a whole number of commands, and then copies all the bytes:

```
mul r8             ; the size, divided by 0x90 without the rest
shr rdx, 7
...
call operator new  ; that number * 0x90
...
mov r8d, ebx       ; the whole size
call memcpy
```

With a size of 0x23f, it makes room for 3 commands (0x1b0 bytes) and copies 0x23f. The last 0x8f bytes are after the end of the buffer.

## The fix

```sh
gander changes old/dwmcore.dll new/dwmcore.dll CCommandBuffer::Initialize
```

With the flag, the new code multiplies again and compares. When the size is not a whole number of commands, it returns an error (0x80070057, `E_INVALIDARG`):

```
  + 0x1800114ba  shr rdx, 7
  + 0x1800114be  lea rax, [rdx + rdx*8]
  + 0x1800114c2  shl rax, 4
  + 0x1800114c6  cmp rcx, rax
  + 0x1800114c9  je 0x1800114f0
  ...
  + 0x1800114d8  mov r9d, 0x80070057
```

It also checks two fields of each command after the copy, `cmp dword ptr [rax], 3` and `cmp dword ptr [rax + 0xc], 7`. The old code did not.

## Sources

- [Analysis by Core Security](https://www.coresecurity.com/core-labs/articles/windows-dwm-core-library-elevation-privilege-vulnerability-cve-2024-30051), with the sizes of this example

Next: [003, two bugs with one CVE](003-two-bugs-in-clfs.md)
