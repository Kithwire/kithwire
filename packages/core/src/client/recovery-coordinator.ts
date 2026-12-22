import { MESSAGE_PAGE_MAX } from "../protocol/limits";
import type { CardActionEvent } from "../types/card";
import type { MessageUpdate, MessagesRefresh } from "../types/message";
import type { Timers } from "./deps";
import { RecoveryJournal } from "./recovery-journal";
import {
  abortableDelay,
  type RecoveryPage,
  type RecoveryRequest,
  trackRecoveryRequest,
  waitForRecoveryRequest,
} from "./recovery-request";

const RECOVERY_DEADLINE_MS = 10000;
const RECOVERY_RETRY_FIRST_MS = 1000;
const RECOVERY_RETRY_MAX_MS = 30000;

export interface RecoveryHost {
  timers: Timers;
  isConnected(): boolean;
  cursorOf(channelId: string): number;
  fetchLatestPage(
    channelId: string,
    signal: AbortSignal,
  ): Promise<RecoveryPage>;
  publish(refresh: MessagesRefresh): void;
  /** Continues live catch-up of a channel never seen before from its recovered page. */
  syncFrom(channelId: string, newestId: number): void;
}

interface RecoveryAttempt {
  request: RecoveryRequest;
  result?: RecoveryPage;
  aborted: boolean;
}

/**
 * Repairs the channels a 1011 `sync:<channel>` close hinted at: one channel at
 * a time, it fetches the latest page over REST and publishes it as a silent
 * refresh, retrying with capped backoff until the page arrives or the gateway
 * says the channel is gone.
 */
export class RecoveryCoordinator {
  // Hinted channels stay listed until repaired; only one request and one
  // bounded journal exist at a time.
  private pending = new Set<string>();
  private retryDelays = new Map<string, number>();
  private hintsEnabled = true;
  private epoch = 0;
  private lifecycleAbort: AbortController | undefined;
  private attemptAbort: AbortController | undefined;
  private request: RecoveryRequest | undefined;
  private journal: RecoveryJournal | undefined;

  constructor(private readonly host: RecoveryHost) {}

  /** Changes on every connection change and reset; requests from older generations are stale. */
  get generation(): number {
    return this.epoch;
  }

  get recovering(): ReadonlySet<string> {
    return this.pending;
  }

  hint(channelId: string): void {
    if (this.hintsEnabled) this.pending.add(channelId);
  }

  setHintsEnabled(enabled: boolean): void {
    this.hintsEnabled = enabled;
  }

  /** A connection change ends the running repair; hinted channels stay pending. */
  supersede(): void {
    ++this.epoch;
    this.lifecycleAbort?.abort();
    this.journal = undefined;
  }

  /** Forgets every hinted channel, as when the session ends. */
  reset(): void {
    ++this.epoch;
    this.lifecycleAbort?.abort();
    this.attemptAbort?.abort();
    this.journal?.clear();
    this.journal = undefined;
    this.pending.clear();
    this.retryDelays.clear();
    // `request` is kept until it settles: a fetch that ignores cancellation
    // must not overlap a new one.
  }

  /** Starts repairing the pending channels on a fresh connection. */
  resume(): void {
    if (this.pending.size) void this.repairPending(this.epoch);
  }

  protect(channelId: string, id: number): void {
    this.journal?.protect(channelId, id);
  }

  recordUpdate(update: MessageUpdate): void {
    this.journal?.recordUpdate(update);
  }

  recordDelete(channelId: string, id: number): void {
    this.journal?.recordDelete(channelId, id);
  }

  recordCard(event: CardActionEvent): void {
    this.journal?.recordCard(event);
  }

  /** The channel's sync.response has no more pages. */
  syncFinished(channelId: string): void {
    if (this.journal?.channelId !== channelId) return;
    this.journal.synced = true;
    this.forgetIfDone();
  }

  private async repairPending(epoch: number): Promise<void> {
    while (epoch === this.epoch && this.host.isConnected()) {
      const channelId = this.pending.values().next().value;
      if (!channelId) return;
      const journal = new RecoveryJournal(channelId, () =>
        this.attemptAbort?.abort(),
      );
      this.journal = journal;
      await this.repair(journal, this.host.cursorOf(channelId), epoch);
      if (this.journal === journal) this.journal = undefined;
    }
  }

  private async repair(
    journal: RecoveryJournal,
    cursor: number,
    epoch: number,
  ): Promise<void> {
    const lifecycle = new AbortController();
    this.lifecycleAbort = lifecycle;
    const current = () =>
      !lifecycle.signal.aborted &&
      epoch === this.epoch &&
      this.host.isConnected() &&
      this.journal === journal;
    try {
      while (current()) {
        if (this.request)
          await waitForRecoveryRequest(this.request, lifecycle.signal);
        if (!current()) return;
        const attempt = await this.attempt(journal, lifecycle.signal);
        if (!current()) return;
        if (this.settle(journal, attempt, cursor, current)) return;
        journal.clear();
        const retry = await this.backOff(
          journal.channelId,
          attempt.request,
          lifecycle.signal,
          current,
        );
        if (!retry) return;
      }
    } finally {
      journal.clear();
      if (this.lifecycleAbort === lifecycle) this.lifecycleAbort = undefined;
    }
  }

  private async attempt(
    journal: RecoveryJournal,
    lifecycle: AbortSignal,
  ): Promise<RecoveryAttempt> {
    journal.start();
    const attempt = new AbortController();
    this.attemptAbort = attempt;
    const cancelAttempt = () => attempt.abort();
    lifecycle.addEventListener("abort", cancelAttempt, { once: true });
    const timeout = this.host.timers.setTimeout(
      cancelAttempt,
      RECOVERY_DEADLINE_MS,
    );
    const request = trackRecoveryRequest(
      this.host.fetchLatestPage(journal.channelId, attempt.signal),
      (settled) => {
        if (this.request === settled) this.request = undefined;
      },
    );
    this.request = request;
    try {
      const result = await waitForRecoveryRequest(request, attempt.signal);
      return { request, result, aborted: attempt.signal.aborted };
    } finally {
      this.host.timers.clearTimeout(timeout);
      lifecycle.removeEventListener("abort", cancelAttempt);
      if (this.attemptAbort === attempt) this.attemptAbort = undefined;
    }
  }

  /** True when the channel needs no further attempt. */
  private settle(
    journal: RecoveryJournal,
    attempt: RecoveryAttempt,
    cursor: number,
    current: () => boolean,
  ): boolean {
    if (attempt.aborted) return false;
    if (attempt.request.unavailable) {
      this.retire(journal.channelId);
      return true;
    }
    if (!attempt.result) return false;
    this.accept(journal, attempt.result, cursor, current);
    return true;
  }

  private accept(
    journal: RecoveryJournal,
    page: RecoveryPage,
    cursor: number,
    current: () => boolean,
  ): void {
    const messages = page.messages.slice(-MESSAGE_PAGE_MAX);
    this.host.publish(journal.refresh(messages, page.hasMore));
    if (!current()) return;
    if (cursor === 0) {
      const newest = messages.reduce(
        (id, message) => Math.max(id, message.id),
        0,
      );
      // Only messages past this bounded page can be replayed as new.
      this.host.syncFrom(journal.channelId, newest);
    }
    this.retire(journal.channelId);
    this.forgetIfDone();
  }

  /** Waits for the failed request and the backoff; true to retry this channel now. */
  private async backOff(
    channelId: string,
    request: RecoveryRequest,
    signal: AbortSignal,
    current: () => boolean,
  ): Promise<boolean> {
    // A deadline or journal overflow ends the attempt before its fetch
    // settles; wait for it rather than overlap another request.
    await waitForRecoveryRequest(request, signal);
    if (!current()) return false;
    const delay = this.retryDelays.get(channelId) ?? RECOVERY_RETRY_FIRST_MS;
    this.retryDelays.set(channelId, Math.min(delay * 2, RECOVERY_RETRY_MAX_MS));
    await abortableDelay(this.host.timers, delay, signal);
    if (!current()) return false;
    if (this.pending.size <= 1) return true;
    // Rotate failed repairs so healthy pending channels can also progress.
    this.pending.delete(channelId);
    this.pending.add(channelId);
    return false;
  }

  private retire(channelId: string): void {
    this.pending.delete(channelId);
    this.retryDelays.delete(channelId);
  }

  private forgetIfDone(): void {
    if (this.journal?.done) this.journal = undefined;
  }
}
