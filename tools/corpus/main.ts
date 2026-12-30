#!/usr/bin/env bun
import { check } from "./check/check.ts";
import { show } from "./check/checkFile.ts";
import { measureEngine } from "./engine/engine.ts";
import { reportGaps } from "./census/gaps.ts";
import { reportSwitches } from "./switches/switches.ts";
import { reportSpread } from "./spread/spread.ts";
import { reportStarts } from "./starts/starts.ts";
import { reportStack } from "./stack/stack.ts";
import { reportTexts } from "./texts/texts.ts";
import { reportTypes } from "./types/types.ts";
import { reportVersions } from "./versions/versions.ts";
import { writeConstants } from "./census/readConstants.ts";

const USAGE = `bun tools/corpus/main.ts check [name]    compare what gander reads in the corpus with expected.json. It downloads what is missing
bun tools/corpus/main.ts update [name]   write what gander reads now to expected.json
bun tools/corpus/main.ts show <path>     write everything that gander reads in a file, to compare two versions with diff
bun tools/corpus/main.ts engine [name]   count the functions that gander finds again without the symbols, and compare with engine.json
bun tools/corpus/main.ts engine-update   write those numbers to engine.json
bun tools/corpus/main.ts switches <out>  compare the switches of the programs that switches/build.sh made with what the compiler wrote
bun tools/corpus/main.ts types [name]    compare the types that gander deduces with the debug information, and with types.json
bun tools/corpus/main.ts types-update    write those numbers to types.json
bun tools/corpus/main.ts spread [name]   declare a few functions, count the types that others get, and compare with spread.json
bun tools/corpus/main.ts spread-update   write those numbers to spread.json
bun tools/corpus/main.ts stack [name]    compare where the stack is in each instruction with .eh_frame, and with stack.json
bun tools/corpus/main.ts stack-update    write those numbers to stack.json
bun tools/corpus/main.ts texts [name]    count the texts that are also addresses in programs that never move, and compare with texts.json
bun tools/corpus/main.ts texts-update    write them to texts.json
bun tools/corpus/main.ts versions [name] pair the functions of two versions of a program, and compare with their names and with versions.json
bun tools/corpus/main.ts versions-update write those numbers to versions.json
bun tools/corpus/main.ts starts [name]   run the start of DLLs of Windows, and compare with starts.json
bun tools/corpus/main.ts starts-update   write what they do now to starts.json
bun tools/corpus/main.ts gaps            the parts of ELF and DWARF that no file of the corpus has
bun tools/corpus/main.ts constants <elf.h of glibc> <folder BinaryFormat of LLVM>
                                         reads the list of those parts again, for a new version of the headers`;

const [command, name, folder] = process.argv.slice(2);
switch (command) {
  case "check": process.exitCode = await check(name, false); break;
  case "update": process.exitCode = await check(name, true); break;
  case "show": await show(name!); break;
  case "engine": process.exitCode = await measureEngine(name, false); break;
  case "engine-update": process.exitCode = await measureEngine(name, true); break;
  case "switches": process.exitCode = await reportSwitches(name!); break;
  case "types": process.exitCode = await reportTypes(name, false); break;
  case "types-update": process.exitCode = await reportTypes(name, true); break;
  case "spread": process.exitCode = await reportSpread(name, false); break;
  case "spread-update": process.exitCode = await reportSpread(name, true); break;
  case "stack": process.exitCode = await reportStack(name, false); break;
  case "stack-update": process.exitCode = await reportStack(name, true); break;
  case "texts": process.exitCode = await reportTexts(name, false); break;
  case "texts-update": process.exitCode = await reportTexts(name, true); break;
  case "versions": process.exitCode = await reportVersions(name, false); break;
  case "versions-update": process.exitCode = await reportVersions(name, true); break;
  case "starts": process.exitCode = await reportStarts(name, false); break;
  case "starts-update": process.exitCode = await reportStarts(name, true); break;
  case "gaps": process.exitCode = await reportGaps(); break;
  case "constants": await writeConstants(name!, folder!); break;
  default: console.log(USAGE);
}
