# 008: a copy without a limit in `cldflt.sys`

| | |
|---|---|
| Bug | CVE-2024-30085: a file can make the driver of cloud files write after the end of a buffer |
| Builds | 10.0.22621.3672 (KB5037853, May 2024) -> 10.0.22621.3733 (KB5039212, June 2024) |
| Changed functions | 17, and 2 have a new flag |
| The fix is in | `HsmIBitmapNORMALOpen`, place 2 |

## The list

```sh
gander changes old/cldflt.sys new/cldflt.sys
```

Two functions share a new flag, `Feature_1869521215`: `HsmpCtxCreateStreamContext`, which calls the other one, and `HsmIBitmapNORMALOpen`:

```
changed  function  0x1c006963c HsmIBitmapNORMALOpen  0x1c0077140 HsmIBitmapNORMALOpen  New flag: Feature_1869521215. New check: cmp r14d, 0x1000 (jbe), ...
```

A comparison with 0x1000 is a good sign: it is a limit, and a round number.

## The fix

```sh
gander changes old/cldflt.sys new/cldflt.sys HsmIBitmapNORMALOpen
```

```
  + 0x1c0077532  call 0x1c00102e4        ; Feature_1869521215__private_IsEnabledDeviceUsage
  + 0x1c0077537  test eax, eax
  + 0x1c0077539  je 0x1c00775aa
  + 0x1c007753b  cmp r14d, 0x1000
  + 0x1c0077542  jbe 0x1c00775aa
  + 0x1c0077544  mov ebx, 0xc000cf02
```

Below, in lines that did not change, the function asks for 0x1000 bytes and copies `r14d` bytes there:

```
    0x1c0077804  mov edx, 0x1000
    0x1c0077809  mov ecx, 0x100
    0x1c007780e  mov r8d, 0x6d427348     ; "HsBm"
    ...
    0x1c0077893  mov r8d, r14d
```

The size comes from the file. With the flag, more than 0x1000 is an error.

## Sources

- [STAR Labs](https://starlabs.sg/blog/2024/12-all-i-want-for-christmas-is-a-cve-2024-30085-exploit/)
- [SSD Secure Disclosure](https://ssd-disclosure.com/ssd-advisory-cldflt-heap-based-overflow-pe/)

Next: [009, a fix that is not where the bug is](009-two-bugs-in-kernel-streaming.md)
