import type { DebugSession } from "./debugSession.ts";

/** Runs all the processes of a program at the same time, and gives what happens to each one. `run`: runs one until its next stop. */
export class Processes<Stop> {
  /** Those that did not end. null: it is stopped. */
  private readonly alive = new Map<DebugSession, Promise<Stop> | null>();
  private readonly ready: { process: DebugSession; stop: Stop }[] = [];
  private wake: (() => void) | null = null;
  private isInterrupted = false;
  /** Those that the program made and are not ready. */
  private coming = 0;
  /** All that were there at some moment. */
  readonly all: DebugSession[] = [];

  constructor(readonly first: DebugSession, private readonly run: (process: DebugSession) => Promise<Stop>) {
    this.alive.set(first, null);
    this.join(first);
  }

  /** The next stop of any of them. Those that are stopped go on first. null: all of them ended. */
  async next(): Promise<{ process: DebugSession; stop: Stop } | null> {
    for (const [process, stop] of this.alive) if (stop === null) this.goOn(process);
    while (this.ready.length === 0) {
      if (!this.areAlive) return null;
      await new Promise<void>((resolve) => { this.wake = resolve; });
    }
    const next = this.ready.shift()!;
    this.alive.set(next.process, null);
    return next;
  }

  get areAlive(): boolean {
    return this.alive.size + this.coming > 0;
  }

  /** false: one of them stopped, and nobody asked for it yet. */
  get areRunning(): boolean {
    return this.coming === 0 && this.ready.length === 0 && [...this.alive.values()].every((stop) => stop !== null);
  }

  ended(process: DebugSession): void {
    this.alive.delete(process);
  }

  interrupt(): void {
    this.isInterrupted = true;
    for (const [process, stop] of this.alive) if (stop !== null) process.interrupt();
  }

  /** The next stop of each one that runs now. */
  others(): Promise<{ process: DebugSession; stop: Stop }[]> {
    return Promise.all([...this.alive].flatMap(([process, stop]) => (stop === null ? [] : [stop.then((stop) => ({ process, stop }))])));
  }

  /** How many stops their conditions did not want. */
  get skipped(): number {
    return this.all.reduce((sum, { wanted }) => sum + wanted.skipped, 0);
  }

  get unread(): number {
    return this.all.reduce((sum, { wanted }) => sum + wanted.unread, 0);
  }

  /** Ends all of them. The first one is the last, because its connection has the others. */
  async stop(): Promise<void> {
    for (const stop of this.alive.values()) stop?.catch(() => {}); // what they still ask gets no answer, and nobody waits for it
    await Promise.all([...this.alive.keys()].filter((process) => process !== this.first).map((process) => process.stop()));
    await this.first.stop();
  }

  private async add(coming: Promise<DebugSession | null>): Promise<void> {
    this.coming++;
    const made = await coming;
    this.coming--;
    if (made !== null) {
      this.join(made); // before it runs, because it can make others at once
      this.goOn(made);
      if (this.isInterrupted) made.interrupt();
    }
    this.wake?.();
  }

  private join(process: DebugSession): void {
    this.all.push(process);
    process.onFork((made) => this.add(made));
  }

  private goOn(process: DebugSession): void {
    this.alive.set(process, this.run(process).then((stop) => {
      this.ready.push({ process, stop });
      this.wake?.();
      return stop;
    }));
  }
}
