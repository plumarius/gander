# 001: IPv6 options in `tcpip.sys`

| | |
|---|---|
| Bug | CVE-2024-38063: packets of IPv6 can run code in the kernel |
| Builds | 10.0.22621.3958 (KB5040527, July 2024) -> 10.0.22621.4036 (KB5041585, August 2024) |
| Changed functions | 14, and 1 has a new flag |
| The fix is in | `Ipv6pProcessOptions`, place 1 |

## The list

```sh
gander changes old/tcpip.sys new/tcpip.sys
```

The file has thousands of functions, and 14 changed. These are the first two:

```
changed  function  0x1c006dadc Ipv6pProcessOptions         0x1c006dadc Ipv6pProcessOptions         New flag: Feature_1223761209. New check: test r10d, r10d (je). 228 of 269 instructions are the same, and 48 new
changed  function  0x1c00082dc WfpAleInsertRemoteEndpoint  0x1c00082dc WfpAleInsertRemoteEndpoint  Only other offsets: 0x1e70a0 -> 0x1e7090, 0x1e7060 -> 0x1e7050. 1390 of 1392 instructions are the same, and 2 new
```

The second one only uses data that moved. Only the first one has a new flag or a new comparison, so there is one function to read.

## The fix

```sh
gander changes old/tcpip.sys new/tcpip.sys Ipv6pProcessOptions
```

`-` is an old line and `+` a new one. The compiler also moved code, so the diff has more lines than these:

```
  + 0x1c006de9f  call 0x1c00d3ea4        ; Feature_1223761209__private_IsEnabledDeviceUsage
  + 0x1c006dea4  test eax, eax
  ...
  + 0x1c006dec8  test r10d, r10d
  + 0x1c006decb  je 0x1c006ded4
  - 0x1c0116688  call 0x1c0190d10        ; IppSendErrorList
  + 0x1c006decd  call 0x1c00230f0        ; IppSendError
```

When the options of a packet are wrong, the old code calls `IppSendErrorList`, which goes through all the packets of the list. The next packets then continue with a state that is
not right. With the flag, the new code calls `IppSendError`, for this packet only.

## Sources

- [Critical Analysis of CVE-2024-38063](https://www.db-thueringen.de/servlets/MCRFileNodeServlet/dbt_derivate_00068871/ilm1-202520021_005-008.pdf), which found the same change
- [Proof of concept by ynwarcs](https://github.com/ynwarcs/CVE-2024-38063)

Next: [002, with many more changes](002-heap-overflow-in-dwm.md)
