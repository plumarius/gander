# Examples: find what a Windows update fixed

Microsoft says that an update fixes a bug in a file, and almost never says where. Each example takes a public CVE, compares the last build with the bug and the first one
with the fix, and finds the function.

| | Bug | File | Changed functions | The fix is in | Place in the list |
|---|---|---|---|---|---|
| [001](001-ipv6-options-in-tcpip.md) | CVE-2024-38063 | `tcpip.sys` | 14 | `Ipv6pProcessOptions` | 1 |
| [002](002-heap-overflow-in-dwm.md) | CVE-2024-30051 | `dwmcore.dll` | 177 | `CCommandBuffer::Initialize` | 3 |
| [003](003-two-bugs-in-clfs.md) | CVE-2024-49138 | `clfs.sys` | 65 | `LoadContainerQ` and `WriteMetadataBlock` | 1 and 3 |
| [004](004-two-fixes-in-afd.md) | CVE-2024-38193 | `afd.sys` | 20 | `AfdConnect`, or the functions of registered I/O | 2, or 5 and 7 |
| [005](005-one-missing-check-in-afd.md) | CVE-2023-21768 | `afd.sys` | 1 | `AfdNotifyRemoveIoCompletion` | 1 |
| [006](006-wrong-type-in-mskssrv.md) | CVE-2023-36802 | `mskssrv.sys` | 2 | `FSRendezvousServer::FindObject` | 2 |
| [007](007-kernel-only-door-in-appid.md) | CVE-2024-21338 | `appid.sys` | 2 | `AipDeviceIoControlDispatch` | 1 |
| [008](008-copy-without-limit-in-cldflt.md) | CVE-2024-30085 | `cldflt.sys` | 17 | `HsmIBitmapNORMALOpen` | 2 |
| [009](009-two-bugs-in-kernel-streaming.md) | CVE-2024-35250, CVE-2024-30084 | `ks.sys` | 9 | `KspPropertyHandler` and `UnserializePropertySet` | 1 and 3 |
| [010](010-table-index-in-wldap32.md) | CVE-2024-49113 | `wldap32.dll` | 2 | `LdapChaseReferral` | 1 |
| [011](011-changed-while-read-in-ntoskrnl.md) | CVE-2024-30088 | `ntoskrnl.exe` | 982 | `AuthzBasepCopyoutInternalSecurityAttributes` and `...AttributeValues` | 4 and 3 |

Start with 001, which explains each step.

## Get the two builds

The repo has no files of Microsoft, so download them. You need both builds of the file, and the PDB of each one.

1. [Winbindex](https://winbindex.m417z.com/) has a list of the builds of each file, with links to the symbol server of Microsoft. The examples use Windows 11 22H2, and
   each one says its builds. Take two that follow each other, because they have fewer other changes.
2. `gander info old/tcpip.sys` says the `buildId` and the `debugFile`. The PDB is at `https://msdl.microsoft.com/download/symbols/tcpip.pdb/<buildId>/tcpip.pdb`.
3. Put each PDB next to its file. The two PDBs have the same name, so use two folders:

```
old/tcpip.sys  old/tcpip.pdb
new/tcpip.sys  new/tcpip.pdb
```

## Read the list

```sh
gander changes old/tcpip.sys new/tcpip.sys                      # the functions that changed
gander changes old/tcpip.sys new/tcpip.sys Ipv6pProcessOptions  # how one of them changed
```

- **`New flag`** is first. Microsoft often leaves the old code next to the fix, and a flag chooses one, so that it can turn the fix off. The flags that few functions have go before the others.
- **`New check`** is next: the function has a comparison that it did not have.
- **The rest** can also have the fix. No flag does not mean no fix: 005 and 006 have none, and 005 has no new comparison either.

## How much the order helps

We chose these bugs because somebody else published which function had the bug. The fix is always in the first four places, except one of the two possible ones in 004.
Eleven updates are not many, and in most of them only a few functions changed. 002 and 011 are the ones with many changes. In 011 the flags leave 4 functions of 982, but many of the 982 are data that gander takes for functions.

In 001 to 004 we also measured the list without the flags. `New check` alone already put the fix near the start: 1, 2, 3 and 4, and 1. In 002 that was luck, because 98 functions have one and their addresses gave the order.
The flag says which changes go together, and it puts the 3 functions of that fix before 94 of another change. In 003 and 004 it moves some of them one place or two, up or down.
