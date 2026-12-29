# `run --if` is checked inside QEMU

`gander run ./a.out --at hot --if 'rdi==500'` leaves out most of the stops. gander looked at each one: four messages to QEMU, and then QEMU translated the program again.
A thousand of them took a second. Now gander gives the condition to our QEMU, which goes on by itself when it is false, and does more than a million in a second.

There is one tree of operations for a condition, with two readers. `evaluate.ts` works it out in gander, and `encode.ts` writes it as code for a small machine in QEMU, where each
operation comes after its values:

```
rdi==500    register 5, 8 bytes | constant 500 | ==
```

QEMU only leaves out what it is sure about. gander checks each stop that QEMU gives it again, so both have to agree before the user sees one.

## Considered options

- **Make each stop faster**, with fewer messages. There is still one for each stop, and gander has to wait for it.
- **The conditions of the protocol of gdb** (`Z0,...;X`), which are code for a machine with a stack too. They have no texts, their numbers have 64 bits, and nothing says how many
  stops they left out, so `hit` and the note at the end would be wrong. QEMU does not have them either.
- **Translate the condition to code of the processor.** It would be faster, but it is much more code in QEMU. Now a condition takes less than a microsecond.

## Consequences

- Three things are the same as in gander: numbers do not end at 64 bits, memory that the process does not have is neither true nor false, and each arrival counts once. The tests run the same
  condition in both and compare all the answer.
- QEMU has numbers of 128 bits. When a result does not fit, the program stops, and gander decides.
- gander still looks at each stop for writes, system calls, `bad-write` and `bad-read`, for a place on a `syscall` instruction, for a condition that does not fit in one message, and with
  another server, such as `gdbserver`. A signal can make a `syscall` start again, and only gander knows that it is the same arrival.
- Each answer of QEMU about a stop says how many it left out before. When something ends the program without a word, such as `SIGKILL`, that number is lost, and `notes` says it.
- QEMU gets the condition again when a library comes, because the addresses in it can change.
