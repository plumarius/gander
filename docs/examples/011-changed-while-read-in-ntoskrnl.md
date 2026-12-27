# 011: a name that changes while the kernel uses it, in `ntoskrnl.exe`

| | |
|---|---|
| Bug | CVE-2024-30088: a program can make the kernel write to an address that it chooses |
| Builds | 10.0.22621.3672 (KB5037853, May 2024) -> 10.0.22621.3733 (KB5039212, June 2024) |
| Changed functions | 982 in the list, and 4 have a new flag. Many of the 982 are not functions (see below) |
| The fix is in | `AuthzBasepCopyoutInternalSecurityAttributes`, place 4, and `AuthzBasepCopyoutInternalSecurityAttributeValues`, place 3 |

## The list

```sh
gander changes old/ntoskrnl.exe new/ntoskrnl.exe
```

This is the kernel, with 12 MB. The command takes more than a minute, and the list has 982 changed functions. The flags leave four:

| Place | Function | Flags |
|---|---|---|
| 1 | `LdrResSearchResource` | `Feature_1875039550` |
| 2 | `LdrpResGetMappingSize` | `Feature_1875039550` |
| 3 | `AuthzBasepCopyoutInternalSecurityAttributeValues` | `Feature_3391791421`, `Feature_2516935995` |
| 4 | `AuthzBasepCopyoutInternalSecurityAttributes` | `Feature_2516935995`, `Feature_3391791421` |

So there are two changes to read. The first two functions are another change, about the resources of a file.

The number 982 is too high, and this is a known problem of gander. The kernel has texts and other data between its code, and gander takes some of them for functions. 691 of the 982 have no name, and
those that we looked at are of this kind. Of the 291 with a name, 172 only use data that moved.

## The fix

```sh
gander changes old/ntoskrnl.exe new/ntoskrnl.exe AuthzBasepCopyoutInternalSecurityAttributes
```

The kernel writes the name of an attribute in the memory of the program. First it writes there where the name goes, and then `RtlCopyUnicodeString` reads that address back and copies the text.
Between the two, another thread of the program can change the address. This old code is still there without the flag:

```
    0x1407cf10b  lea rcx, [rdi - 0x48]               ; the memory of the program
    0x1407cf11f  mov qword ptr [rdi - 0x40], rax     ; the address of the text
    0x1407cf123  call 0x1402200d0                    ; RtlCopyUnicodeString
```

With the flag, the address is in the stack of the kernel until the copy ends, and only then the kernel writes it for the program:

```
  + 0x1407cf0f8  call 0x140415af4                    ; Feature_3391791421__private_IsEnabledDeviceUsage
  ...
  + 0x1407cf13b  lea rcx, [rsp + 0x38]               ; &var_50
  + 0x1407cf145  mov qword ptr [rsp + 0x40], rax     ; var_48
  + 0x1407cf14a  call 0x1402200d0                    ; RtlCopyUnicodeString
  + 0x1407cf14f  movups xmm0, xmmword ptr [rsp + 0x38]
  + 0x1407cf154  movdqu xmmword ptr [rdi - 0x48], xmm0
```

The other flag is about the list of attributes, which is also in the memory of the program. A new function, `AuthzBasepProbeAndInsertTailList`, adds to it.

## Sources

- [Proof of concept by tykawaii98](https://github.com/tykawaii98/CVE-2024-30088), with the code of the fix
- [AttackerKB](https://attackerkb.com/topics/y8MOqV0WPr/cve-2024-30088)

Back to [all the examples](README.md)
