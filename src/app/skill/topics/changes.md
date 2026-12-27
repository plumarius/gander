# Compare two versions of a file

When a program got an update, look at what changed. This is the shortest way to a bug that the new version fixes.

```sh
gander changes ./httpd-1.0 ./httpd-1.1              # the functions, data and strings that are not the same. The old file goes first
gander changes ./httpd-1.0 ./httpd-1.1 parse_chunk  # how the code of that function changed. A name or an address of the old file
gander changes ./httpd-1.0 ./httpd-1.1 0x4a10 0x4b80    # two functions that you choose
```

```
change   kind      old                 new                 note
changed  function  0x4a10 parse_chunk  0x4b80 parse_chunk  New check: cmp eax, 0x1000 (jbe). Now uses: "chunk of %d bytes is too long". 131 of 134 instructions are the same, and 9 new
changed  function  0x5230 log_request  0x53a0 log_request  Only other offsets: 0x458 -> 0x460. 88 of 90 instructions are the same, and 2 new
changed  data      0x9120              0x9160              at +0x8: 00100000 -> 00200000
new      string    -                   0x8f02              chunk of %d bytes is too long
```

What only moved is the same: addresses, distances, and names that gander made from them. So is the line of the source that `assert` and others get.
In files of Microsoft that both have their PDB, the functions with a `New flag` are first. An update often leaves the old code next to the fix, and a flag such as `Feature_116888888` chooses one: start there. The flags that few functions have are first, because one that many have is a bigger change and not one fix. A flag can also be for something new that is not a fix. No flag does not mean no fix, so look at the rest too. A new function with a flag has `Uses the flag`.
Then come the functions with a `New check`, because most fixes add a comparison or change one. In brackets is the jump that uses it. This is only a hint: a fix can also be below. `Other number: cmp rbx, 0x20 -> 0x30` is a comparison that was there, with another limit.
A line that only uses another register for the same value is the same too. gander follows the value through the jumps, and when it is not sure, the line is a change.
`Only other offsets` in many functions is a field that moved in a struct, and these functions are last. In one function alone it can be the fix.
`It is probably this function` means that nothing but its similar code says it. A function that is `gone` can also be there with other code: give both addresses to see them together.
With another compiler or other options, the code of a function is another one, but it uses the same numbers, texts and functions. gander pairs those too, and they are last in the list. About 2 of 100 are wrong.
Two functions or two globals can change places in one function only. When gander cannot know which code is the old one, it shows all that use them.

The diff has `-` for the old lines, with their old address, and `+` for the new ones. Lines without a sign have the address of the new file.
A line of the diff such as `(12 equal, now at 0x4c31)` is a block that only moved. `movedStack` has the places of the stack that moved in all the function, and these lines count as equal.

When almost all functions changed, somebody used another compiler or other options. Then the list has hundreds of functions, and its order says little. Start from the new strings and imports, and look for `New check` with a number that only one function has.
A fix can be incomplete. Check it with `emulate` or `run` in both files, with the same input.
To move your names and comments to a new version, see `gander skill project`.
