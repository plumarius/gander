import { basename, join, resolve } from "node:path";
import { afterPrologue, findRecorded, isRecording, LibraryStore, LinkScope, type MemoryQuestion, type OpenImage, parseCondition, parseMemoryQuestion, type Peer, qemuProgram, quoteWord, type Recorded, runProgram, systemCallNumber, userFolders, type WatchQuestion, writeRecording } from "../../engine/index.ts";
import type { Address } from "../../shared/index.ts";
import type { ProcessCommand } from "./command.ts";
import { findAddress } from "./findAddress.ts";
import { fileNames } from "./fileNames.ts";
import { hasFolder, whyNotGiven } from "./givenFiles.ts";
import { OutputFile } from "./outputFile.ts";
import { saveMemory } from "./saveMemory.ts";
import { describeStop } from "./stop.ts";
import { findWatched } from "./watched.ts";

/** `parse+0x45` is in the library when `parse` is an import, and not at a stub after the one of `parse`. So is a place after the name of a library, such as `libz.so.1:0x5100`. */
function isInLibrary({ names, functions }: OpenImage, text: string): boolean {
  const [, start, distance] = /^(.+)\+(0x[0-9a-f]+|\d+)$/i.exec(text) ?? [];
  for (const at of start === undefined ? [] : names.find(start)) {
    if (functions.importInSlot(at)) return true; // only the place of its address is here
    const entry = functions.at(at);
    if (entry?.kind === "stub" && entry.to.kind === "import") return BigInt(distance!) >= BigInt(entry.size);
  }
  return /^[^:]+:[^:]/.test(text) && names.find(text).length === 0;
}

export const runCommands: Record<string, ProcessCommand> = {
  run: {
    needs: "process",
    summary: "Run the program in QEMU: where it stops, with its calls, variables and registers",
    args: "[-- argument ...]",
    options: ["at", "if", "stops", "read", "seconds", "stdin", "env", "serve", "send", "root", "record", "get", "output", "libraries", "debug"],
    run: async (opened, args, path, places, { at, condition, reads, stops, seconds, input, variables, serve, send, isRoot, server, record, gets, output }) => {
      const stopAt: { text: string; address: Address | null; isImport: boolean }[] = [];
      const systemCalls: number[] = [];
      const writes: WatchQuestion[] = [];
      const badUses = new Set<"read" | "write">();
      for (const text of at) {
        const [, call] = /^syscall:(.+)$/.exec(text) ?? [];
        if (call !== undefined) {
          const number = systemCallNumber(call);
          if (number === null) return { problem: `Linux has no system call ${call}` };
          systemCalls.push(number);
          continue;
        }
        if (text === "bad-write" || text === "bad-read") {
          badUses.add(text === "bad-write" ? "write" : "read");
          continue;
        }
        if (text.startsWith("write:")) {
          const watched = findWatched(opened, path, text);
          if ("problem" in watched) return watched;
          writes.push(watched);
          continue;
        }
        const isExact = /^0x|^\d+$|[+-](0x[0-9a-f]+|\d+)$/i.test(text); // such as `main+0x12`
        const isOutside = isExact ? isInLibrary(opened, text) : opened.names.find(text).length === 0;
        if (isOutside) {
          stopAt.push({ text, address: null, isImport: false }); // a library can have it, and the process knows which ones there are
          continue;
        }
        const found = findAddress(opened, text);
        if (typeof found === "object") return found;
        if (isExact) stopAt.push({ text, address: found, isImport: false });
        else if (opened.functions.startOf(found) === null) stopAt.push({ text, address: null, isImport: true }); // only the place of its address, which is not code
        else if (opened.image.choices.some(({ resolver }) => resolver === found)) {
          // The code of `memcpy` in a static program only runs once, to choose the best one for the processor. The calls go through a stub.
          const stubs = opened.functions.stubsOf(found);
          stopAt.push(...(stubs.length > 0 ? stubs : [found]).map((address) => ({ text, address, isImport: false })));
        } else stopAt.push({ text, address: afterPrologue(opened, found), isImport: opened.functions.importAt(found) !== null }); // an address means exactly that instruction
      }
      const names = fileNames(opened);
      const wants = condition === null ? null : parseCondition(condition, names);
      if (wants !== null && "problem" in wants) return wants;
      if (wants !== null && at.length === 0) return { problem: "--if needs a place where to look, with --at" };
      const wanted: MemoryQuestion[] = [];
      for (const read of reads) {
        const question = parseMemoryQuestion(read, names);
        if ("problem" in question) return question;
        wanted.push(question);
      }
      const saved = wanted.flatMap(({ file }) => file ?? []);
      if (saved.length > 0 && stops !== 1) return { problem: "--read with a file needs --stops 1, because each stop would write over the file. --if chooses the stop" };
      const wrongInput = input === null ? null : await whyNotGiven(input);
      if (wrongInput !== null) return { problem: wrongInput };
      if (server !== null && (args.length > 0 || input !== null || variables.length + serve.length + send.length > 0)) return { problem: "with --debug, the arguments, the environment, the input and the network of the program go in the command of the server" };
      if (server !== null && isRoot) return { problem: "--root is for the QEMU of gander. With --debug, the user is the one who starts the server" };
      if (server !== null && record !== null) return { problem: "only the QEMU of gander can record, so --record does not go with --debug" };
      if (record !== null && (await Bun.file(record).exists()) && !(await isRecording(record))) return { problem: `${record} is another file, and --record would write over it` };
      const strange = variables.find((variable) => !/^[^=]+=/.test(variable));
      if (strange !== undefined) return { problem: `${strange} is not a variable of the environment. It has a name and a value, such as LANG=C` };
      const peers: (Peer & { files: string[] })[] = [];
      for (const [kind, texts] of [["serve", serve], ["send", send]] as const) for (const text of texts) {
        const [, protocol = "any", port, file] = /^(?:(tcp|udp):)?(\d{1,5})=(.+)$/s.exec(text) ?? [];
        if (file === undefined || Number(port) < 1 || Number(port) > 65535) return { problem: `${text} is not a port and a file, such as 80=answer.txt or udp:53=answer.bin` };
        const wrongFile = await whyNotGiven(file);
        if (wrongFile !== null) return { problem: wrongFile };
        const known = peers.find((peer) => peer.port === Number(port));
        if (known && (kind === "serve" || known.kind === "serve")) return { problem: `with --serve, there can only be one file for the port ${port}` };
        if (known && known.protocol !== protocol) return { problem: `the files for the port ${port} are one conversation, so all of them need the same protocol` };
        if (known) known.files.push(file);
        else peers.push({ kind, protocol: protocol as Peer["protocol"], port: Number(port), files: [file] });
      }
      const wantedFiles = new Map<string, string>();
      for (const text of gets) {
        const [, from, to] = /^([^=\n]+)=(.+)$/s.exec(text) ?? [];
        if (from === undefined || to === undefined) return { problem: `${text} is not a file of the program and a file to write, such as /tmp/out=out.bin` };
        wantedFiles.set(from, to);
      }
      if (server !== null && gets.length > 0) return { problem: "only the QEMU of gander can give the files of the program, so --get does not go with --debug" };
      if (server !== null && output !== null) return { problem: "with --debug, the server can write too, so --output does not go with it" };
      const written = output === null ? null : new OutputFile(output);
      const scope = await LinkScope.open(path, places);
      const findFile = async (module: Parameters<LinkScope["findModule"]>[0]) => {
        const link = "problem" in scope ? null : await scope.findModule(module);
        return link?.kind === "found" ? link.path : null;
      };
      let recorded: Recorded | null = null;
      let left: ReadonlyMap<string, Uint8Array> = new Map();
      const program = server ?? await qemuProgram(opened.image, path, places, { words: args.map(quoteWord).join(" "), input, variables, peers, isRoot, record: record === null ? null : (all) => { recorded = all; }, onOutput: written && written.add, results: gets.length === 0 ? null : { paths: [...wantedFiles.keys()], give: (files) => { left = files; } } });
      const answer = await runProgram(opened, path, program, findFile, new LibraryStore(join(userFolders().cache, "libraries")), { places: stopAt, systemCalls, writes, badUses, condition: wants, reads: wanted, stops, seconds }, (text) => console.error(`${basename(path)}: ${text}`));
      if ("problem" in answer) return answer;
      if (typeof program === "object" && program.loader !== null && program.system === null && await hasFolder(places)) answer.at(-1)!.notes.push(`no folder of --libraries has ${program.loader}, so the program ran with the libc of Debian${program.libraries.size > 0 ? ` and these libraries of the folder: ${[...program.libraries.keys()].join(", ")}` : ". For another libc, the folder has to be the root of a system, or be inside of one"}`);
      await saveMemory(answer[0]!, saved);
      if (written !== null) answer.at(-1)!.notes.push(await orProblem(written.path, async () => `${written.path} has the ${written.close()} bytes that the program wrote`));
      if (record !== null) answer.at(-1)!.notes.push(await orProblem(record, () => save(record, recorded, path)));
      for (const [from, to] of wantedFiles) {
        const bytes = left.get(from);
        answer.at(-1)!.notes.push(bytes === undefined ? `the program left no file ${from}, so gander did not write ${to}` : await orProblem(to, async () => {
          await Bun.write(to, bytes);
          return `${to} has the ${bytes.length} bytes of ${from}`;
        }));
      }
      return answer.map(describeStop);
    },
  },
};

/** The rest of the answer is still good when gander cannot write a file. */
async function orProblem(file: string, write: () => Promise<string>): Promise<string> {
  try {
    return await write();
  } catch (error) {
    return `gander cannot write ${file}: ${(error as Error).message}`;
  }
}

/** Writes a recording, and says it. `path`: the program, which can have another name in the container. */
async function save(record: string, recorded: Recorded | null, path: string): Promise<string> {
  if (recorded === null) return "there is no recording, because QEMU did not end well";
  const program = await findRecorded(recorded, await Bun.file(path).bytes());
  if (program) program.path = resolve(path);
  await writeRecording(record, recorded);
  return `${record} has the code of ${recorded.files.length} files that ran, and ${recorded.calls.length} system calls`;
}
