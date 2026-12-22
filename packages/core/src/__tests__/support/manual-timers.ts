import type { TimerHandle, Timers } from "../../client/deps";

/** Timers that fire only when a test advances them. */
export class ManualTimers implements Timers {
  private now = 0;
  private nextId = 1;
  private pending = new Map<number, { at: number; run: () => void }>();

  setTimeout(callback: () => void, ms: number): TimerHandle {
    const id = this.nextId++;
    this.pending.set(id, { at: this.now + ms, run: callback });
    return id as unknown as TimerHandle;
  }

  clearTimeout(handle: TimerHandle | undefined): void {
    this.pending.delete(handle as unknown as number);
  }

  /** Moves time forward, firing every timer due on the way, earliest first. */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.pending]
        .filter(([, timer]) => timer.at <= until)
        .sort(([a, x], [b, y]) => x.at - y.at || a - b)[0];
      if (!due) break;
      const [id, timer] = due;
      this.pending.delete(id);
      this.now = timer.at;
      timer.run();
    }
    this.now = until;
  }
}
