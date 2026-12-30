# Names, languages and the libraries inside a program

## Tables with the names of functions

A table of records with a name and a function, such as the commands of a server, gives the name of each function: `strings` says
`pointer .data+0x2e2f8 (name of sub_414650)`, the column `entry` of `functions` says `echo`, and `usedBy` says `entry "echo"`.
The name comes from the data and nobody checked it, so read the function before you `rename` it.

For any other pointer, `gander bytes` shows what is next to it. A pointer in `.data.rel.ro` is often part of a longer text or of a
table: `gander uses ./a.out .data.rel.ro+0x138` says which code uses it.

## Names and strings

- `parse.cold` is a part of `parse` that the compiler moved away. It is at the end of its listing.
- The column `uses` of `functions` finds the functions that many others use. `gander uses` has the rows that it counts.
- `strings` looks in any case, so `ERR` also finds `stderr`. Without a text it leaves out those with less than 4 letters, and short ones that nothing uses.
- In Rust and Go a string has no end in the file, so gander ends it where the next one starts. A string can have more text than the program uses.
- Every command also takes the name of the symbol, such as `_ZNK5Shape4areaEv`. Use that one when an answer says that a name can be many
  addresses: `symbols` and `imports` show both.
- In Rust, `main` only starts the program: the one of the source is the function whose address it passes to the next call.
- gander reads `.dwo` and `.dwp` files when they are next to the program.
- The names of a Windows program are in its PDB. gander reads them when it is next to the program and from the same build. `gander info` says its name and
  its `buildId`, which is what a symbol server needs to find it.
- The names of C++ in a PDB, and in the imports and exports of a DLL, also have the types of the function: `gander function` shows
  `int Shape::add(Point *, const Point &)`. They have no members, so declare `struct Point` to see them.
- The linker of Windows joins functions with equal code, so one address can have many names, also of another class. `symbols` shows all of them.

## C++ without symbols

Start with `gander classes ./a.out`: the names of the classes, what they come from, and their virtual functions
in order. `Shape::virtual_2` is the function at place 2 of the table of `Shape`, which the code calls with `call qword ptr [rax + 0x10]`.
`gander classes ./a.out Shape` only gives the ones whose name has `Shape`, and all that come from them.
Two classes with the same base have the same function at the same place, so when you know one, `rename` the others too.

A class with many bases can have a row for each table. `part` is the base whose part of the object uses it, and its functions get the address of that part and
not the start of the object. In a program built with MSVC, the names of the tables are as in the PDB: ``Square::`vftable'{for `Named'}``. Without RTTI, which
most files of Windows do not have, the classes come from the PDB and `bases` is `(not known)` (null in JSON). That does not mean that there are none, and `part` still says one.

## A program with its libraries inside

A static program has the code of its libraries, and without symbols that is most of it. gander knows thousands of versions of the usual ones (glibc,
musl, OpenSSL, zlib, libstdc++, Rust and others) and names their functions, so `call sub_44b0a0` is `call strcpy`, with its parameters:

```sh
gander inside ./a.out               # which libraries, their versions, and how many functions of each one
gander functions ./a.out --own      # only the functions that are not of a library: read these
gander uses ./a.out strcpy          # these names work in all the commands
gander learn libfoo.a               # teach it one more. --name foo changes how gander calls it
gander learn ./sdk/lib/*.a          # each file is a library. With --name sdk, all are one
gander learn                        # what it learned
gander learn foo --remove
```

`library` in `function` and in `functions` says where the name comes from. "which has the same code" is sure. "because of what uses it" means that the code is
of another version, and known code calls it at that place. `--own` can still have functions of a library that changed, so `main` and the functions near it are the
best start. When `inside` does not have a library that the strings of the program name, get its archive (`libfoo.a`, of a version that is near) and `learn` it: a `.so` does not work.
