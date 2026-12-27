# 009: two bugs in `ks.sys`

| | |
|---|---|
| Bugs | CVE-2024-35250 and CVE-2024-30084: a program can use the kernel to make a request that it cannot make itself |
| Builds | 10.0.22621.3672 (KB5037853, May 2024) -> 10.0.22621.3733 (KB5039212, June 2024) |
| Changed functions | 9, and 3 have a new flag |
| The fixes are in | `KspPropertyHandler`, place 1, and `UnserializePropertySet`, place 3 |

## The list

```sh
gander changes old/ks.sys new/ks.sys
```

| Place | Function | Flag |
|---|---|---|
| 1 | `KspPropertyHandler` | `Feature_2849679676` |
| 2 | `SerializePropertySet` | `Feature_594190653` |
| 3 | `UnserializePropertySet` | `Feature_594190653` |

Two flags, and two bugs. DEVCORE found them and says what each one is, but not how Microsoft fixed them. We match each flag with a bug by what the new code does.

## The first fix

`UnserializePropertySet` makes a new request with the data of the program, and the new request comes from the kernel. So the program can use sets of properties that only the kernel should use, such as `KSPROPSETID_DrmAudioStream`.

The fix is not in that function. It is in the one that calls it:

```sh
gander changes old/ks.sys new/ks.sys KspPropertyHandler
```

```
  + 0x1c004e579  call 0x1c000efac                    ; Feature_2849679676__private_IsEnabledDeviceUsage
  ...
  + 0x1c004e589  mov rax, qword ptr [rip - 0x1e4f0]  ; KSPROPSETID_DrmAudioStream
  + 0x1c004e590  cmp qword ptr [r13], rax
  + 0x1c004e594  jne 0x1c004e5a7
  ...
  + 0x1c004e5b0  call 0x1c003b458                    ; UnserializePropertySet
```

The new code refuses that set before the call. It does not change that the request comes from the kernel.

## The second fix

The function reads the request of the program twice: once to check it, and once to use it. Between them, another thread of the program can change it.

```sh
gander changes old/ks.sys new/ks.sys UnserializePropertySet
```

```
  + 0x1c003b53b  call 0x1c000f000                    ; Feature_594190653__private_IsEnabledDeviceUsage
  ...
  + 0x1c003b54b  mov edx, r14d
  + 0x1c003b54e  add rdx, qword ptr [r15 + 0x18]
  ...
  - 0x1c003497d  mov rdx, qword ptr [r13 + 0x20]
```

The old code copies from `[r13 + 0x20]`, the memory of the program. With the flag, the new one copies from the buffer of the kernel at `[r15 + 0x18]`, which the program cannot change.

## Sources

- [DEVCORE, part 1](https://devco.re/blog/2024/08/23/streaming-vulnerabilities-from-windows-kernel-proxying-to-kernel-part1-en/)

Next: [010, a DLL and not a driver](010-table-index-in-wldap32.md)
