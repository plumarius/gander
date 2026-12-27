# 005: one missing check in `afd.sys`

| | |
|---|---|
| Bug | CVE-2023-21768: a program can make the kernel write to any address |
| Builds | 10.0.22621.608 (KB5017389, September 2022) -> 10.0.22621.1105 (KB5022303, January 2023) |
| Changed functions | 1, without a new flag or a new check |
| The fix is in | `AfdNotifyRemoveIoCompletion`, place 1 |

## The list

```sh
gander changes old/afd.sys new/afd.sys
```

In four months, one function changed:

```
changed  function  0x1c006f92c AfdNotifyRemoveIoCompletion  0x1c006f92c AfdNotifyRemoveIoCompletion  185 of 185 instructions are the same, and 5 new
```

There is no `New flag` and no `New check`. All the old instructions are still there, so the fix is in the 5 new ones.

## The fix

```sh
gander changes old/afd.sys new/afd.sys AfdNotifyRemoveIoCompletion
```

```
    0x1c006fb74  test r15b, r15b
    0x1c006fb77  je 0x1c006fbb4
  + 0x1c006fb79  mov edx, 4
  + 0x1c006fb7e  mov r8d, edx
  + 0x1c006fb81  mov rcx, qword ptr [r14 + 0x18]
  + 0x1c006fb85  call qword ptr [rip - 0x107c4]      ; import ProbeForWrite
    0x1c006fb91  mov rcx, qword ptr [r14 + 0x18]
    0x1c006fb95  mov eax, dword ptr [rsp + 0x44]     ; var_304
    0x1c006fb99  mov dword ptr [rcx], eax
```

The program gives the pointer at `[r14 + 0x18]`, and the kernel writes a number there. The old code did not look at the pointer. `ProbeForWrite` refuses an address of the kernel.

The function already called `ProbeForWrite` in another place, so the list does not say `Now uses: ProbeForWrite`. Only the diff shows it.

## Sources

- [Guide of ghidriff](https://clearbluejar.github.io/ghidriff/docs/guides/Diffing%20afd.sys%20-%20CVE-2023-21768/), which compares other builds and finds the same function
- [Revisiting CVE-2023-21768](https://edivandh.github.io/revisiting-cve-2023-21768/)

Next: [006, the wrong type of object](006-wrong-type-in-mskssrv.md)
