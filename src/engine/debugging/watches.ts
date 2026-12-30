import type { HeapCode, HeapUse, Stop, Target } from "../../debugger/index.ts";
import type { Address } from "../../shared/index.ts";
import type { Location } from "../project/linkScope.ts";

/** Memory where a write stops the process. `name`: what the user called it. `at`: a place of a file, or an address of the process, which is the same in each run of QEMU. */
export interface WatchQuestion { name: string; at: Location | Address; size: number }
export interface Watched extends WatchQuestion { at: Address }

/** One write to watched memory. `before` null: the memory was not there. */
export interface Write extends Watched {
  before: Uint8Array | null;
  after: Uint8Array | null;
  /** The number of the system call that wrote it. null: an instruction of the program did. */
  call: number | null;
}

/** The memory that a process has to stop before writing to. */
export class Watches {
  /** By address and size. Each one has the bytes of the last time that gander looked. */
  private readonly watched = new Map<string, Watched & { bytes: Uint8Array | null }>();
  /** The threads that did not do their write yet. QEMU stops before the instruction, and a processor after it. */
  private readonly pending = new Set<string | null>();
  private heap: { code: HeapCode; uses: ReadonlySet<HeapUse> } | null = null;
  private last: (Watched & { before: Uint8Array | null; call: number | null }) | null = null;

  constructor(private readonly target: Target) {}

  /** All that the user wants now. It stays the same after `clear`. */
  get wanted() {
    return { watched: [...this.watched.values()], heap: this.heap };
  }

  /** Those of a process that made this one with `fork`. */
  async take({ watched, heap }: Watches["wanted"]): Promise<void> {
    for (const each of watched) await this.add(each);
    if (heap) await this.addHeap(heap.code, heap.uses);
  }

  /** false: the target cannot. */
  async add(wanted: Watched): Promise<boolean> {
    const { at, size } = wanted;
    if (!(await this.target.watchWrites(at, size))) return false;
    this.watched.set(`${at} ${size}`, { ...wanted, bytes: await this.target.read(at, size) });
    return true;
  }

  /** Also these uses of memory outside of the blocks that it gives. false: the target cannot. */
  addHeap(code: HeapCode, uses: ReadonlySet<HeapUse>): Promise<boolean> {
    this.heap = { code, uses };
    return this.target.stopAtBadUses(code, uses);
  }

  /** The process has other memory now. */
  clear(): void {
    this.heap = null;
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
    const found = [...this.watched.values()].find(({ at, size }) => reason.address >= at && reason.address < at + BigInt(size));
    if (!found) return;
    const { bytes, ...watched } = found;
    const { at, size } = watched;
    const isPending = reason.call === null && this.target.stopsBeforeWrites;
    this.last = { ...watched, before: isPending ? await this.target.read(at, size) : bytes, call: reason.call };
    if (isPending) this.pending.add(thread);
  }

  /** What the last write did, after its instruction ran. null: there was none. */
  async finished(): Promise<Write | null> {
    const { last } = this;
    if (!last) return null;
    const { name, at, size } = last;
    const after = await this.target.read(at, size);
    this.watched.set(`${at} ${size}`, { name, at, size, bytes: after });
    this.last = null;
    return { ...last, after };
  }
}
