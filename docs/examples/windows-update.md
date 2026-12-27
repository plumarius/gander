# Find what a Windows update fixed

Microsoft says that an update fixes a bug in a file, and almost never says where. This example finds the function, with two builds of the file.
The bug is CVE-2024-38063: packets of IPv6 can run code in the kernel. The fix came in August 2024, in `tcpip.sys`.

## Get the two builds

You need the last build with the bug and the first one with the fix, and the PDB of each. The repo has no files of Microsoft, so download them.

1. [Winbindex](https://winbindex.m417z.com/?file=tcpip.sys) has a list of the builds of each file, with links to the symbol server of Microsoft. For Windows 11 22H2, take
   10.0.22621.3958 (KB5040527, July) and 10.0.22621.4036 (KB5041585, August). Builds that follow each other have fewer other changes.
2. `gander info old/tcpip.sys` says the `buildId` and the `debugFile`. The PDB is at `https://msdl.microsoft.com/download/symbols/tcpip.pdb/<buildId>/tcpip.pdb`.
3. Put each PDB next to its file. The two PDBs have the same name, so use two folders:

```
old/tcpip.sys  old/tcpip.pdb
new/tcpip.sys  new/tcpip.pdb
```

## Look at what changed

```sh
gander changes old/tcpip.sys new/tcpip.sys
```

The file has thousands of functions. 14 changed, and one has a new comparison. It is also the only one with a new feature flag:

```
changed  function  0x1c006dadc Ipv6pProcessOptions         0x1c006dadc Ipv6pProcessOptions         New flag: Feature_1223761209. New check: test r10d, r10d (je). 228 of 269 instructions are the same, and 48 new
changed  function  0x1c00082dc WfpAleInsertRemoteEndpoint  0x1c00082dc WfpAleInsertRemoteEndpoint  Only other offsets: 0x1e70a0 -> 0x1e7090, 0x1e7060 -> 0x1e7050. 1390 of 1392 instructions are the same, and 2 new
```

Microsoft often leaves the old code next to the fix, and a flag chooses one, so that it can turn the fix off.

## Look at the function

```sh
gander changes old/tcpip.sys new/tcpip.sys Ipv6pProcessOptions
```

The compiler also moved code, so the diff has more lines. These are the ones around the flag:

```
  + 0x1c006de9f  call 0x1c00d3ea4        ; Feature_1223761209__private_IsEnabledDeviceUsage
  + 0x1c006dea4  test eax, eax
  ...
  + 0x1c006decb  je 0x1c006ded4
  - 0x1c0116688  call 0x1c0190d10        ; IppSendErrorList
  + 0x1c006decd  call 0x1c00230f0        ; IppSendError
```

With the flag, a packet with bad options calls `IppSendError`, for that packet only. Before, it called `IppSendErrorList`, for all the packets of the list, and the next ones
continued with a state that was not right. [Other people](https://www.db-thueringen.de/servlets/MCRFileNodeServlet/dbt_derivate_00068871/ilm1-202520021_005-008.pdf) found the same change.

## Other updates

The same with four updates of Windows 11 22H2. We chose the bugs because somebody else published which function had the bug. "Place" is where that function is in the list.

| Bug | File and builds | Changed functions | With `New check` | With `New flag` | Function | Place |
|---|---|---|---|---|---|---|
| CVE-2024-38063 | `tcpip.sys` 3958 -> 4036 | 14 | 1 | 1 | `Ipv6pProcessOptions` | 1 |
| [CVE-2024-30051](https://www.coresecurity.com/core-labs/articles/windows-dwm-core-library-elevation-privilege-vulnerability-cve-2024-30051) | `dwmcore.dll` 3527 -> 3593 | 177 | 98 | 98 | `CCommandBuffer::Initialize` | 3 |
| CVE-2024-49138, [first](https://hnsecurity.it/blog/cve-2024-49138-windows-clfs-heap-based-buffer-overflow-analysis-part-1/) and [second](https://hnsecurity.it/blog/cve-2024-49138-windows-clfs-heap-based-buffer-overflow-analysis-part-2/) bug | `clfs.sys` 4541 -> 4601 | 65 | 5 | 4 | `CClfsBaseFilePersisted::LoadContainerQ` and `WriteMetadataBlock` | 1 and 3 |
| [CVE-2024-38193](https://i.blackhat.com/BH-USA-26/Presentations/USA-26-Angelboy-VulnerabilitiesAssemble-REV-01.pdf) | `afd.sys` 3672 -> 4036 | 20 | 8 | 3 | `AfdConnect` | 2 |

Two of them are harder than their place says:

- **`dwmcore.dll`: one update has many changes.** 94 functions have `Feature_1849091389`, which is about something else. The fix has `Feature_2986246461`, and only 3 functions have that one.
  gander puts the flags that few functions have first, so the fix is before the 94. An update with many small flags would have more functions before it.
- **`afd.sys`: one update can fix several bugs, and a flag can be far from the fix.** [Another analysis](https://blog.exodusintel.com/2024/12/02/windows-sockets-from-registered-i-o-to-system-privileges/)
  gives the same CVE to a race in `AfdRioGetAndCacheBuffer` and `AfdRioDereferenceBuffer`. Both changed too, in places 7 and 5, with a `New check` and without a `New flag`:
  `DriverEntry` reads the flag once and keeps it in the variable `Feature_AfdRioCachedBuffer_IsEnabled`, and they look at that variable. The list does not say which change is the CVE.

In these four, `New check` alone already put the fix near the start: 1, 2, 3 and 4, and 1. In `dwmcore.dll` that was luck, because 98 functions have one and their addresses gave the order. The flag makes the list a little shorter, and says which changes go together.
A fix can also have no flag and no new comparison. Then it is in the rest of the list.
