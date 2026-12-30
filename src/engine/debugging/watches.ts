import type { Stop, Target } from "../../debugger/index.ts";
import type { Address } from "../../shared/index.ts";

/** Memory where a write stops the process. `name`: what the user called it. */
export interface Watched { name: string; at: Address; size: number }

/** One write to watched memory. `before` null: the memory was not there. */
export interface Write extends Watched {
  /** Of all the watched memory that it wrote to, because two can be the same bytes, and one call of the system can write to many. */
  names: readonly string[];
  before: Uint8Array | null;
  after: Uint8Array | null;
  /** The number of the system call that wrote it. null: an instruction of the program did. */
  call: number | null;
}

const keyOf = ({ name, at, size }: Watched) => `${at} ${size} ${name}`;
const has = ({ at, size }: Watched, address: Address) => address >= at && address < at + BigInt(size);

/** The memory that a process has to stop before writing to. */
export class Watches {
  /** By name, address and size. When two have the same bytes, the last one gives the write its name. Each one has the bytes of the last time that gander looked. */
  private readonly watched = new Map<string, Watched & { bytes: Uint8Array | null }>();
  /** The threads that did not do their write yet. QEMU stops before the instruction, and a processor after it. */
  private readonly pending = new Set<string | null>();
  private last: (Omit<Write, "names" | "after"> & { address: Address }) | null = null;

  constructor(private readonly target: Target) {}

  /** false: the target cannot. */
  async add(wanted: Watched): Promise<boolean> {
    const { at, size } = wanted;
    if (!(await this.target.watchWrites(at, size))) return false;
    this.watched.set(keyOf(wanted), { ...wanted, bytes: await this.target.read(at, size) });
    return true;
  }

  /** The process has other memory now. */
  clear(): void {
    this.watched.clear();
    this.pending.clear();
    this.last = null;
  }

  isPending(thread: string | null): boolean {
    return this.pending.has(thread);
  }

  async stopped({ reason, thread }: Stop): Promise<void> {
    this.pending.delete(thread);
    if (reason.kind !== "writes") return;
    const found = [...this.watched.values()].findLast((each) => has(each, reason.address));
    if (!found) return;
    const { bytes, ...watched } = found;
    const { at, size } = watched;
    const isPending = reason.call === null && this.target.stopsBeforeWrites;
    this.last = { ...watched, before: isPending ? await this.target.read(at, size) : bytes, call: reason.call, address: reason.address };
    if (isPending) this.pending.add(thread);
  }

  /** What the last write did, after its instruction ran. null: there was none. */
  async finished(): Promise<Write | null> {
    const { last } = this;
    if (!last) return null;
    this.last = null;
    const { address, ...write } = last;
    const names: string[] = [];
    let after: Uint8Array | null = null;
    for (const each of this.watched.values()) {
      const now = await this.target.read(each.at, each.size);
      // The target only gives the first address of a write, so other bytes that changed say the rest.
      const isIn = has(each, address);
      if (isIn || (each.bytes !== null && now !== null && !Buffer.from(now).equals(each.bytes))) names.push(each.name);
      if (isIn) each.bytes = now; // the others keep the old ones, because the write of another thread there can wait for its turn
      if (keyOf(each) === keyOf(last)) after = now;
    }
    return { ...write, names, after };
  }
}
