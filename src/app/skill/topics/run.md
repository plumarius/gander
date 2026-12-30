# Run the whole program

`run` runs the program in QEMU, in a container without network, and gives each stop in one answer. It runs the code of the file,
so ask the user first when you do not know where the file comes from.

```sh
gander run ./a.out --at syscall:write --read rsi:rdx        # what it writes. A size can be a register
gander run ./a.out --at syscall:write --read rip-2:20i      # the code there, also when the program unpacked it in memory. The call is 2 bytes before rip
gander run ./a.out --at fopen --if 'text[rdi]=="/etc/app.conf"'   # who opens this file?
gander run ./a.out --at syscall:connect                     # who calls the system for it? It also works in a static program without names
gander run ./a.out --at write:0x7f3a10:8 --stops 5          # the same for the heap or the stack. An address of a stop is the same in the next run with the same arguments
gander run ./a.out --at bad-write                           # the first write next to a block of malloc, or to one that is free
gander run ./a.out --at bad-read                            # the same for reads: an information leak, or a use after free
gander run ./login.cgi --env REQUEST_METHOD=GET --env 'QUERY_STRING=user=a'   # as a web server starts it
gander run ./client --serve 80=answer.http --at parse_answer       # it connects to 127.0.0.1:80, and gets the file
gander run ./httpd --send 8080=request.http --at recv       # it listens at 8080, gets the file, and `answers` has what it said. It ends soon after the answer. The file can have many requests for one connection
gander run ./syslogd --root --send 514=packet.bin -- -n         # the same with UDP: each file is one packet. --root is for a server that changes its user when it starts
gander run ./ftpd --send 21=user.txt --send 21=pass.txt     # a conversation: the second file goes after the answer to the first one. With UDP, it goes to the port that answered, as TFTP needs
gander run ./pack --get /tmp/out=out.bin -- in.txt /tmp/out  # it can only write in /tmp, and this brings the file here
gander run ./packed --at 0x401a30 --stops 1 --read rdi:0x10000=code.bin  # memory in a file, such as what the program unpacked
gander run ./gen --output out.bin                           # all that it writes to stdout and stderr, byte for byte
gander run ./a.out --seconds 2                              # it hangs: in which loop, or which thread waits for another?
gander run ./httpd --libraries ./rootfs                     # with the libraries of a firmware image
gander run ./a.out --debug "ssh box gdbserver - ./a.out"    # on a real computer
```

The container has no network, only 127.0.0.1, so point a client there with its arguments or its configuration. To try a hostile answer, change the file and run it again.
`--serve` and `--send` work with TCP and with UDP, and gander finds out which one the program uses. When a server has both on one port, as DNS does, `--send udp:53=query.bin` chooses. `notes` says when nobody got the file, for example because the server listens at another port.
The program is not root, so a server that says that it cannot change its user or its group needs `--root`. On Linux without Docker, that one needs `sudo gander`. Give a server its option to stay in the foreground, if it has one. Users come from `/etc/passwd` in the folder of `--libraries`.
A program that reads commands from stdin can leave when the file ends, also before an answer comes.

Use it for what the listing does not say: a value, where a call through a register goes, or how often code runs. `stopped` says why, such as `it got to parse_header`, and the first row of `calls` is
where. `(not set yet)` is a variable whose function has not started to write it: read the registers. `output` comes with the last stop,
and has the last 4096 letters that the program wrote. `notes` says when there was more, and `--output` saves all of it. `answers` has what it said to each file of `--send`, as text or as a hex dump. With `--json`, it has all the bytes. After a signal the program goes on, so the next stop says if it was a crash (`SIGSEGV ended it`).
Numbers are decimal, and hexadecimal with `0x`: `--read rsp+16:8` and `--read rsp+0x10:8` are the same. `--read` gives a variable of the file whole and 32 bytes of the rest, or the size that you say, at most 4096. With `=<file>` and `--stops 1`, up to 16 MiB go to a file, byte for byte. The time to read them counts for `--seconds`.
Read `notes` in the last stop: it says if a limit ended the program, and which places of `--at` it never got to. `--at` also stops the processes that the program makes with `fork`,
and `process` says which one it was. A process that ends well is not a stop. When a process starts another program with `exec`, `notes` has its name, and the places of `--at` wait until a process has the open file again. So this also works for a program that a script starts. Only a program that is not for x86-64 Linux leaves the debugger, such as `ls` without `--libraries`. At the end of the time, `stopped` and `threads` say what each thread waits for: `thread 13 waits for 0x404100, which thread 10 has`. Two threads that wait for each other are a deadlock. `threads` also has one line for each other process. The program can read its own folder and the
current one, so a relative file in its arguments works, and it can only write in `/tmp`.

## Writes and reads outside of the heap

A program with a damaged heap often crashes much later, in `free`. `--at bad-write` stops before the write that damages it. It sees writes next to a block or in one that is free. A write far away, as with a wrong 32-bit offset, does not stop, but it often crashes right there:

```
stopped       it writes 16 bytes at 0x589300, right after the 1536 bytes that malloc gave
block         0x588d00, 1536 bytes, given to sub_405310+0x4a
calls
  __memcpy_avx_unaligned_erms+0x1bb  0x461dbb
  luaL_addvalue+0x51  0x407041
```

`given to` is the code that called `malloc`, and `freed by` the one that called `free`. The program keeps its own `malloc`, so its addresses do not change.
`--at bad-read` stops before a bad read, which most times does not crash: it gives data of another block to who asked, or uses a pointer from memory that is free. Use both together to see more.
`memcpy`, `strlen` and the other functions of libc that use memory stop at their start, with all the bytes that they need. So `rdi`, `rsi` and `rdx` are the arguments, and the second row of `calls` is who called:

```
stopped       it reads 5 bytes at 0x4062b8, right after the 24 bytes that malloc gave
block         0x4062a0, 24 bytes, given to make+0x9
calls
  memcpy/memmove  0x1643c0
  main+0x2fa  0x402912
```

Each instruction stops once for each block, because an overflow is most times a loop. It also works in static programs without names, when gander knows their libc.
It does not see a write or a read that starts inside of another block, or a program with its own allocator. Memory that nobody wrote yet is not a bad read. A read that has some good bytes can be on purpose, so `u32` at the last 2 bytes of a block does not stop, and a loop of the program that reads 16 bytes at a time can go 128 bytes too far. The program takes two to four times as long.

## Conditions and addresses

`--if` compares numbers with `== != < > <= >=`, and joins them with `&&` and `||`. `--read` takes the same addresses:

- A register, also `edi`, `di` or `dil`, is its number. A name of the file is its address, so `rdi==counter` says that `rdi` points to it.
- `u32[rsp+8]` is what is in memory there: 4 bytes. There are `u8`, `u16`, `u32` and `u64`, and `i8` to `i64` with a sign.
  They go inside each other, with `+`, `-`, `*` and `&`: `u32[u64[rdi+16]+8]==3`, `u32[table+rax*4]==0` or `rdi&0xfff==0`.
- A register has no sign. `signed(edi)<0` looks at its 32 bits with one.
- `text[rsi]=="GET"` is all the text until its zero, and `text[rsi] contains "GET"` a part of it. `!=` works too, and `\n` or `\x1b` in the quotes.
- `hit>=500` leaves out the first 499 stops of the process.
- `--if` is fast at a place in the code: a million stops that it leaves out take about a second. With `syscall:`, `write:`, `bad-write`, `bad-read` or `--debug`, each one takes 1 to 10 ms, and thousands of them need more `--seconds`.
  A stop with `and not by --at` is only where the time ended.
- When the process does not have the memory, it does not stop, and `notes` says how many times.

```sh
gander run ./a.out --at copy --if 'rdx>rcx'                 # more bytes than the buffer has
gander run ./a.out --at parse_header --if 'u64[counter]==5 && hit>=3'    # counter is a variable of 8 bytes
gander run ./a.out --at parse_header --read 'u64[rdi+16]:32'    # 32 bytes from the pointer that is at offset 16 of a struct
```

## Which code ran

`--record` writes which code runs, in all the processes, and how many times. `ran` answers questions about it without running the program again:

```sh
gander run ./a.out --stdin almost.key --record almost.run
gander run ./a.out --stdin bad.key --record bad.run
gander ran ./a.out bad.run                 # the functions that ran: where to look in a program that you do not know
gander ran ./a.out almost.run bad.run      # only what is not the same
```

```
difference                address  where          first  second
block only in almost.run  0x1245   sub_1220+0x25  7      0
other number of times     0x1240   sub_1220+0x20  8      1
```

Change one thing at a time between the two runs. Here the loop goes on while the letters of the key are right, so `sub_1220` compares it.
`times` counts how many times the function started. For a library, give its file: `gander ran ./libc.so.6 bad.run`. Code that the program
makes or unpacks in memory is not there. A function with a loop that a limit ended has the number of that moment.

## What it asked the system for

The same recording has the system calls, as strace writes them:

```sh
gander syscalls ./a.out bad.run
```

```
process  thread  call                                          result
8        8       openat(AT_FDCWD,"/etc/server.key",O_RDONLY)   -1 errno=2 (No such file or directory)
8        8       exit_group(1)                                 -
```

Start here when a program fails and does not say why: the last calls before it ends often have the file that is missing or the address that does not
answer. Then `--at syscall:openat` gives the functions that lead to the call, and the file is in `rsi`. A `-` is a call that did not come back.
`Interrupted system call` in the last calls is most times gander, which stopped the program at the end of its time. Long texts are cut.
