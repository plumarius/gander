export interface Option {
  type: "boolean" | "string";
  summary: string;
  /** What comes after it, such as `<file>`. */
  value?: string;
  short?: string;
  /** It can be there many times. */
  multiple?: boolean;
}

/** All the options, once. Each command says which ones it has. */
export const OPTIONS = {
  help: { type: "boolean", short: "h", summary: "shows this" },
  json: { type: "boolean", summary: "prints JSON" },
  limit: { type: "string", value: "<number>", summary: "how many rows to print at most, or lines of code in function. The answer says how many are left" },
  skip: { type: "string", value: "<number>", summary: "how many of them to leave out at the start" },
  project: { type: "string", value: "<folder>", summary: "the project to use. Without it, the one of the current folder or of one above" },
  libraries: { type: "string", multiple: true, value: "<path>", summary: "a folder to search for libraries, such as the root of a firmware image, or one library" },
  crash: { type: "string", value: "<log>", summary: "reads the file next to a crash log" },
  debug: { type: "string", value: "<server>", summary: "runs the program there: qemu, host:port, or a command such as \"ssh box gdbserver - ./a.out\"" },
  headers: { type: "string", multiple: true, short: "I", value: "<folder>", summary: "a folder to search for headers" },
  define: { type: "string", multiple: true, short: "D", value: "<name>=<value>", summary: "a macro that the header needs" },
  copy: { type: "boolean", summary: "puts a copy of each file in the folder files of the project" },
  agent: { type: "boolean", summary: "the edit is by an agent and not by the user. undo and redo then change those edits" },
  own: { type: "boolean", summary: "only the functions that do not come from a library that gander knows" },
  name: { type: "string", value: "<text>", summary: "how to call the library. All the files are then one library. Without it, the name of the file" },
  remove: { type: "boolean", summary: "takes it away" },
  reason: { type: "string", value: "<text>", summary: "why the edit is right" },
  seconds: { type: "string", value: "<number>", summary: "how long it can take. Without it, 5, and 60 in fuzz" },
  at: { type: "string", multiple: true, value: "<place>", summary: "where to stop: a name, an address, a function of a library such as malloc or libc:malloc, a system call such as syscall:connect, memory that changes such as write:counter or write:0x4c5010:8, or bad-write and bad-read for what is outside of the blocks of malloc" },
  if: { type: "string", value: "<condition>", summary: "only stop there when it is true, such as rdi==5, u32[rsp+8]!=0, text[rdi]==\"hello\" or rdx>rcx && hit>=3" },
  stops: { type: "string", value: "<number>", summary: "how many times to stop at most. Without it, 10" },
  read: { type: "string", multiple: true, value: "<address>:<size>", summary: "memory to show at each stop, such as rsi:32, rsi:rdx, rsp+0x20:8, counter or u64[rdi+16]:32, or instructions, such as rip:20i. With =<file>, such as rdi:0x10000=out.bin, the bytes go to a file" },
  stdin: { type: "string", value: "<file>", summary: "what the program reads from stdin" },
  serve: { type: "string", multiple: true, value: "<port>=<file>", summary: "answers with the file each time that the program connects to the port of 127.0.0.1, or sends it a packet of UDP. udp:53=... or tcp:53=... is only one of them" },
  send: { type: "string", multiple: true, value: "<port>=<file>", summary: "sends the file when the program listens at the port, with TCP or UDP, and shows its answer. Again for the same port: the next message, which goes after the answer to the one before. udp:53=... or tcp:53=... chooses one" },
  root: { type: "boolean", summary: "the program is root in its container, for a server that changes its user when it starts" },
  env: { type: "string", multiple: true, value: "<name>=<value>", summary: "a variable of the environment, such as LANG=C" },
  record: { type: "string", value: "<file>", summary: "writes which code ran, and the system calls, for the commands ran and syscalls" },
  file: { type: "string", multiple: true, value: "<name>=<path>", summary: "a file that the function finds when it opens the name, such as notes.txt=./notes.txt. In fuzz, =input is the bytes that change, such as photo.png=input" },
  get: { type: "string", multiple: true, value: "<path>=<file>", summary: "copies here a file that the program wrote, such as /tmp/out=out.bin" },
  output: { type: "string", value: "<file>", summary: "the file to write: in run, with all that the program writes to stdout and stderr, and the answer only has the end. In bytes, with the bytes" },
  seed: { type: "string", multiple: true, value: "<path>", summary: "a file with a good input to start from, or a folder with some of them. Smaller ones are faster" },
  returns: { type: "string", multiple: true, value: "<name>=<number>", summary: "what a function or a system call gives back, without running it, such as getppid=5. For the calls that find a file, such as open=-2, only for the files that --file does not give" },
  set: { type: "string", multiple: true, value: "<address>=<value>", summary: "what a global variable has before it runs, such as count=3 or 0x4020=bytes:00ff" },
} as const satisfies Record<string, Option>;

export type OptionName = keyof typeof OPTIONS;

/** What every command has. */
export const COMMON: readonly OptionName[] = ["json", "limit", "skip", "project", "help"];
/** What the screen has, which opens without a command. */
export const SCREEN: readonly OptionName[] = ["crash", "debug", "libraries", "project", "help"];
/** What a command that writes something has. */
export const AUTHOR: readonly OptionName[] = ["agent", "reason"];
