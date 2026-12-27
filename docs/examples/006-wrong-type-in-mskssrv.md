# 006: the wrong type of object in `mskssrv.sys`

| | |
|---|---|
| Bug | CVE-2023-36802: the driver uses an object of one type as if it were another, larger one |
| Builds | 10.0.22621.1848 (KB5027231, June 2023) -> 10.0.22621.2283 (KB5030219, September 2023) |
| Changed functions | 2, without a new flag |
| The fix is in | `FSRendezvousServer::FindObject`, place 2 |

## The list

```sh
gander changes old/mskssrv.sys new/mskssrv.sys
```

```
changed  function  0x1c000894c FSRendezvousServer::Close       0x1c000894c FSRendezvousServer::Close             New check: cmp dword ptr [rdi + 0x30], 1 (jne), ...
changed  function  0x1c0008f98 FSRendezvousServer::FindObject  0x1c0008fe8 FSRendezvousServer::FindStreamObject  Other number: cmp dword ptr [rdx + 0x30], 1 -> 2. 30 of 56 instructions are the same, and 4 new
```

The second line already says the fix. The function has another name, `FindStreamObject`, and gander still knows that it is the same one. And it compares the type of the object with 2 and not with 1.

## The fix

```sh
gander changes old/mskssrv.sys new/mskssrv.sys FSRendezvousServer::FindObject
```

```
  - 0x1c0008fab  cmp dword ptr [rdx + 0x30], 1
  + 0x1c0008ff7  cmp dword ptr [rdx + 0x30], 2
  - 0x1c0008faf  jne 0x1c0008ffd
  + 0x1c0008ffb  jne 0x1c0009044
```

The driver has objects of type 1 (a context, 0x78 bytes) and of type 2 (a stream, 0x1d8 bytes). The old function looked in the list of contexts or in the list of streams, and returned what it found.
Its callers used it as a stream, so with a context they read and wrote after its end. The new function only looks for streams.

## Sources

- [STAR Labs](https://starlabs.sg/blog/2026/06-old-bug-harder-rules-exploiting-cve-2023-36802-without-the-usual-shortcuts/), which compares the same two builds
- [Project Zero](https://googleprojectzero.github.io/0days-in-the-wild/0day-RCAs/2023/CVE-2023-36802.html)

Next: [007, a door that only the kernel should use](007-kernel-only-door-in-appid.md)
