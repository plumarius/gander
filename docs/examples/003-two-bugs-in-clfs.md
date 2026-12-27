# 003: two bugs in `clfs.sys`

| | |
|---|---|
| Bug | CVE-2024-49138: two bugs in the Common Log File System driver, with one CVE |
| Builds | 10.0.22621.4541 (KB5046732, November 2024) -> 10.0.22621.4601 (KB5048685, December 2024) |
| Changed functions | 65, and 4 have a new flag |
| The fixes are in | `CClfsBaseFilePersisted::LoadContainerQ`, place 1, and `CClfsBaseFilePersisted::WriteMetadataBlock`, place 3 |

## The list

```sh
gander changes old/clfs.sys new/clfs.sys
```

These four have a new flag. Each bug has its own:

| Place | Function | Flag |
|---|---|---|
| 1 | `CClfsBaseFilePersisted::LoadContainerQ` | `Feature_2825505080` |
| 2 | `CClfsLogFcbPhysical::ReadLogBlock` | `Feature_3563702585` |
| 3 | `CClfsBaseFilePersisted::WriteMetadataBlock` | `Feature_1587832123` |
| 4 | `sub_1c00455c0`, a function without a name | `Feature_1587832123` |

The place says nothing about which one matters more: 1 and 2 have one function for each flag. `ReadLogBlock` is another change, and the sources of this page do not talk about it.

## The first fix

```sh
gander changes old/clfs.sys new/clfs.sys CClfsBaseFilePersisted::LoadContainerQ
```

`FlushImage` can fail, and then the function releases a container. The old code reads the pointer of the container from the block of the file after the call,
when the block can have something else. The new code keeps the pointer before the call:

```
  + 0x1c002c5ff  mov rsi, qword ptr [rdi + 0x18]     ; keeps the pointer
    0x1c002c606  call 0x1c003447c                    ; CClfsBaseFilePersisted::FlushImage
    ...
  - 0x1c002c5b9  mov rcx, qword ptr [rdi + 0x18]     ; the old code reads it here
  - 0x1c002c5bd  mov rax, qword ptr [rcx]
  + 0x1c002c629  mov rax, qword ptr [rsi]            ; the new one uses what it kept
```

## The second fix

```sh
gander changes old/clfs.sys new/clfs.sys CClfsBaseFilePersisted::WriteMetadataBlock
```

The file has two copies of each block, and the second one is the shadow. After an error, the old code releases the block that it could not write, also when it is a shadow. The new code asks first:

```
  + 0x1c0035a3b  call 0x1c000b3e0        ; Feature_1587832123__private_IsEnabledDeviceUsage
  ...
  + 0x1c0035a50  call 0x1c003b374        ; CClfsBaseFilePersisted::IsShadowBlock
  + 0x1c0035a55  test al, al
```

For a shadow, it releases the original block.

## Sources

- HN Security, [part 1](https://hnsecurity.it/blog/cve-2024-49138-windows-clfs-heap-based-buffer-overflow-analysis-part-1/) about `LoadContainerQ` and
  [part 2](https://hnsecurity.it/blog/cve-2024-49138-windows-clfs-heap-based-buffer-overflow-analysis-part-2/) about `WriteMetadataBlock`

Next: [004, where the sources do not agree](004-two-fixes-in-afd.md)
