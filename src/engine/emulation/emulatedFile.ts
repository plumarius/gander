import type { Target } from "../../debugger/index.ts";
import { isElf } from "../../loaders/index.ts";
import { type Address, address } from "../../shared/index.ts";
import type { OpenImage } from "../openImage.ts";
import { registerValue } from "../run/liveValues.ts";
import { THREAD } from "./layout.ts";

/** A program or one of its libraries. `name`: such as `libz.so.1`, for what is in it. */
export interface ProgramFile { open: OpenImage; name: string }

const MAGIC_SIZE = 4;

/** A file in the memory of the emulated program. */
export class EmulatedFile {
  /** What `fs` points to. */
  thread = THREAD;
  /** In a program for Windows, its copy of the thread variables. */
  windowsVariables: { at: Address; size: bigint } | null = null;

  constructor(
    readonly open: OpenImage, readonly name: string,
    /** The distance from the addresses of the file to those of the program. */
    readonly base: bigint,
    /** Where the copy of its thread variables starts. null: it has none. */
    public threadStart: Address | null,
    /** What each function that chooses gives back, with the addresses of the file. */
    public chosen: ReadonlyMap<Address, Address>,
  ) {}

  /** The memory that the program can change: its variables, and those of the thread. */
  get writable(): { at: Address; size: bigint }[] {
    const { mappings, threadData } = this.open.image;
    const variables = mappings.filter(({ permissions }) => permissions.write).map(({ address: at, size }) => ({ at: this.toProgram(at), size }));
    if (this.windowsVariables) return [...variables, this.windowsVariables];
    return this.threadStart === null ? variables : [...variables, { at: this.threadStart, size: threadData!.distance }];
  }

  /** The first address that has something of the file. */
  get start(): Address {
    return this.toProgram(this.open.image.mappings[0]!.address);
  }

  /** Where the first bytes of the file are. null: they are not in the memory of the program. */
  get header(): Address | null {
    const { mappings, details } = this.open.image;
    return mappings.find(({ source, address }) => source?.offset === 0n && (details.format === "pe" || isElf(this.open.memory.read(address, MAGIC_SIZE))))?.address ?? null;
  }

  /** The program made its thread itself, with a new copy of the variables. */
  async moveThread(target: Target): Promise<void> {
    const thread = registerValue(await target.registers(), "fs_base");
    if (this.threadStart !== null) {
      this.threadStart = address(this.threadStart - this.thread + thread);
      await target.emulator.setThreadStart(this.threadStart);
    }
    this.thread = thread;
  }

  /** The address in the file. null: it is not in it. */
  toImage(at: bigint): Address | null {
    const found = address(at - this.base);
    return this.open.memory.mappingOf(found) ? found : null;
  }

  toProgram(at: Address): Address {
    return address(at + this.base);
  }
}
