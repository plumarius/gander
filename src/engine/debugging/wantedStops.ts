import type { RegisterValues, Stop, StopReason, Target } from "../../debugger/index.ts";
import type { Condition } from "./condition.ts";
import type { Moment } from "./evaluate.ts";
import { isNormalSignal } from "./signals.ts";

/** Chooses the stops that the user wants to know about. Our QEMU leaves out most of the others, and all that it reports is checked again here. */
export class WantedStops {
  /** For those at breakpoints, system calls, writes and reads. null: all of them. */
  condition: Condition | null = null;
  /** How many `condition` did not want. */
  skipped = 0;
  /** How many of these needed memory that the process does not have. */
  unread = 0;
  /** Which one of all the stops this is, also with the skipped ones. */
  hit = 0;
  /** How many there were. It is more than `hit` when other threads got to a breakpoint at the same moment. */
  private count = 0;
  /** `hit` is of this stop, because QEMU counted it. */
  private isCounted = false;
  /** What the target checks now. null: nothing. */
  private given: { code: Uint8Array; hits: number } | null = null;
  private canCheck = true;
  /** Where the process has the open file. */
  toProcess: Moment["toProcess"] = (at) => at;

  constructor(private readonly target: Target) {}

  /** The target checks the condition from now on, when it can. `isOff`: every breakpoint has to stop the process. The addresses of the condition can change at each stop, and so can the count, so it is told before each time that the process goes on. */
  async giveCondition(isOff: boolean): Promise<void> {
    const code = isOff || !this.canCheck ? null : this.condition?.encode(this.toProcess) ?? null;
    const { given, count: hits } = this;
    if (code === null ? given === null : given?.hits === hits && Buffer.from(given.code).equals(code)) return;
    this.given = code && { code, hits };
    this.canCheck = await this.target.stopWhen(this.given);
    if (!this.canCheck) this.given = null;
  }

  /** Adds what the target left out before this stop. */
  stopped({ reason, checked }: Stop): void {
    if (reason.kind === "exec" || (checked && (reason.kind === "exited" || reason.kind === "killed"))) this.given = null; // a new program has another QEMU
    if (checked) {
      this.skipped += checked.leftOut;
      this.unread += checked.unread;
      this.count = checked.hits;
      if (this.given) this.given.hits = checked.hits;
    }
    this.isCounted = checked !== null && checked.hit !== null;
    this.hit = checked?.hit ?? this.count;
  }

  async has(reason: StopReason, registers: () => Promise<RegisterValues>): Promise<boolean> {
    if (reason.kind === "signal") return !isNormalSignal(reason); // not every target passes them without a stop
    if (reason.kind === "leavesSystem") return false; // the user wants the arguments
    if (reason.kind !== "breakpoint" && reason.kind !== "entersSystem" && reason.kind !== "writes" && reason.kind !== "badUse") return true;
    if (!this.isCounted) this.hit = ++this.count;
    if (this.condition === null) return true;
    const isWanted = await this.condition.evaluate({ registers: await registers(), read: (at, size) => this.target.read(at, size), toProcess: this.toProcess, hit: this.hit });
    if (!isWanted) this.skipped++;
    if (isWanted === null) this.unread++;
    return isWanted === true;
  }

  /** For a process that ended: it was so sudden, as with SIGKILL, that the target did not tell what it left out. */
  get isUnknown(): boolean {
    return this.given !== null;
  }
}
