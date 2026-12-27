# 007: a door only for the kernel in `appid.sys`

| | |
|---|---|
| Bug | CVE-2024-21338: a program can choose a function that the kernel calls |
| Builds | 10.0.22621.2506 (KB5031455, October 2023) -> 10.0.22621.3155 (KB5034765, February 2024) |
| Changed functions | 2, and 1 has a new flag |
| The fix is in | `AipDeviceIoControlDispatch`, place 1 |

## The list

```sh
gander changes old/appid.sys new/appid.sys
```

```
changed  function  0x1c001df20 AipDeviceIoControlDispatch  0x1c001df20 AipDeviceIoControlDispatch  New flag: Feature_2959575357. New check: test eax, eax (je). Now uses: ExGetPreviousMode. 400 of 404 instructions are the same, and 12 new
changed  function  0x1c001c0bc AipForEachPlugin            0x1c001c0bc AipForEachPlugin            Only other offsets: 0x16290 -> 0x162b0. 28 of 29 instructions are the same, and 1 new
```

`Now uses: ExGetPreviousMode` says almost everything. That function says if a program or the kernel made the request.

## The fix

```sh
gander changes old/appid.sys new/appid.sys AipDeviceIoControlDispatch
```

```
  + 0x1c001e028  call 0x1c0001148                    ; Feature_2959575357__private_IsEnabled
  + 0x1c001e02d  test eax, eax
  + 0x1c001e02f  je 0x1c001e04b
  + 0x1c001e031  call qword ptr [rip - 0x4a00]       ; import ExGetPreviousMode
  + 0x1c001e03d  test al, al
  + 0x1c001e03f  je 0x1c001e04b
  + 0x1c001e041  mov ebx, 0xc0000010
  + 0x1c001e046  jmp 0x1c001e570
    0x1c001e04b  cmp dword ptr [rdi + 0x10], 0x20
```

One request of this driver has the address of a function in its data, and the driver calls it. That is right only when the kernel makes the request. Now a program gets an error,
0xc0000010 (`STATUS_INVALID_DEVICE_REQUEST`).

The bug is in the function that makes the call, `AipSmartHashImageFile`, and that one did not change. The fix is before it, in the function that receives the requests.

## Sources

- [Lazarus and the FudModule rootkit](https://www.gendigital.com/blog/insights/research/lazarus-and-the-fudmodule-rootkit-beyond-byovd-with-an-admin-to-kernel-zero-day), which names the same flag
- [Analysis by Nero22k](https://nero22k.github.io/posts/windows-applocker-driver-elevation-of-privilege-cve-2024-21338/), with a comparison of the two files

Next: [008, a copy without a limit](008-copy-without-limit-in-cldflt.md)
