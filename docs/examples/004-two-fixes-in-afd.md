# 004: two fixes in `afd.sys`

| | |
|---|---|
| Bug | CVE-2024-38193: a program can use memory of the kernel that is free, through a socket |
| Builds | 10.0.22621.3672 (KB5040527, July 2024) -> 10.0.22621.4036 (KB5041585, August 2024) |
| Changed functions | 20, and 3 have a new flag |
| The fix is in | `AfdConnect`, place 2, or the functions of registered I/O, places 5 and 7. The sources do not agree |

## The list

```sh
gander changes old/afd.sys new/afd.sys
```

| Place | Function | Note |
|---|---|---|
| 1 | `DriverEntry` | `New flag: Feature_3695514937` |
| 2 | `AfdConnect` | `New flag: Feature_3168083257` |
| 3 | `AfdCreate` | `New flag: Feature_3168083257` |
| 4 to 8 | five functions of registered I/O (`AfdRio...`) | `New check`, without a flag |

There are two groups. Each one is a fix:

- **`AfdConnect` and `AfdCreate`** share a flag. `AfdConnect` has seven new comparisons.
- **The functions of registered I/O** have no flag in the list, but they have one in their code.

## A flag in a variable

```sh
gander changes old/afd.sys new/afd.sys AfdRioGetAndCacheBuffer
```

```
  + 0x1c004bedb  cmp byte ptr [rip + 0xd3be], 0      ; Feature_AfdRioCachedBuffer_IsEnabled
  + 0x1c004bee2  je 0x1c004bf03
  + 0x1c004bee4  mov rcx, rbx
  + 0x1c004bee7  call 0x1c004c9fc                    ; AfdRioReferenceBuffer
  ...
  - 0x1c004b48f  lock inc dword ptr [rbx + 0x14]
```

The old code only adds 1 to the count of users of a buffer, also when somebody else releases that buffer at the same time. The new code calls `AfdRioReferenceBuffer`, which can say no.

`DriverEntry` is what reads the flag. It does it once, when the driver starts, and keeps the answer:

```mermaid
flowchart LR
  flag["Feature_3695514937"] --> entry["DriverEntry"]
  entry --> variable["Feature_AfdRioCachedBuffer_IsEnabled"]
  variable --> get["AfdRioGetAndCacheBuffer"]
  variable --> dereference["AfdRioDereferenceBuffer"]
  variable --> others["and three more"]
```

So a function can have a flag that the list does not say. When `DriverEntry` has a new flag, look at what it does with the answer.

## Which one is the CVE

- [Exodus Intelligence](https://blog.exodusintel.com/2024/12/02/windows-sockets-from-registered-i-o-to-system-privileges/) says that it is a race between `AfdRioGetAndCacheBuffer` and `AfdRioDereferenceBuffer`.
- [A talk at Black Hat USA 2026](https://i.blackhat.com/BH-USA-26/Presentations/USA-26-Angelboy-VulnerabilitiesAssemble-REV-01.pdf) says that `AfdConnect` did not check something.

The update changed both. `gander changes` shows what changed, and it cannot say which change has which CVE.

Next: [005, one missing check](005-one-missing-check-in-afd.md)
