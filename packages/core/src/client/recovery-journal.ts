import type { CardActionEvent } from "../types/card";
import type { Message, MessageUpdate, MessagesRefresh } from "../types/message";

/** Most live mutations one recovery attempt records before it starts over. */
export const RECOVERY_JOURNAL_LIMIT = 256;

/**
 * The recovery of one channel's latest page over REST. While the request is
 * in flight it records the live mutations that arrive, so the refreshed page
 * cannot overwrite them; past RECOVERY_JOURNAL_LIMIT it gives up the attempt.
 */
export class RecoveryJournal {
  /** The page has been published. */
  latest = false;
  /** The channel's sync.response has finished. */
  synced = false;
  private journaling = false;
  private changedIds = new Set<number>();
  private deletedIds = new Set<number>();
  private updates = new Map<number, MessageUpdate>();
  private cardActions: CardActionEvent[] = [];

  constructor(
    readonly channelId: string,
    private readonly onOverflow: () => void,
  ) {}

  get done(): boolean {
    return this.latest && this.synced;
  }

  /** Starts recording for a new attempt, dropping what an earlier one recorded. */
  start(): void {
    this.clear();
    this.journaling = true;
  }

  clear(): void {
    this.journaling = false;
    this.changedIds.clear();
    this.deletedIds.clear();
    this.updates.clear();
    this.cardActions = [];
  }

  /** Marks a message as changed live; false when nothing is being recorded for it. */
  protect(channelId: string, id: number): boolean {
    if (channelId !== this.channelId || !this.journaling) return false;
    if (this.changedIds.has(id)) return true;
    if (this.full()) {
      this.overflow();
      return false;
    }
    this.changedIds.add(id);
    return true;
  }

  recordUpdate(update: MessageUpdate): void {
    if (!this.protect(update.channelId, update.id)) return;
    this.updates.set(update.id, update);
    // Full metadata in message.updated replaces any earlier card deltas.
    this.dropCardActions(update.id);
  }

  recordDelete(channelId: string, id: number): void {
    if (!this.protect(channelId, id)) return;
    this.deletedIds.add(id);
    this.updates.delete(id);
    this.dropCardActions(id);
  }

  recordCard(event: CardActionEvent): void {
    if (!this.protect(event.channelId, event.messageId)) return;
    if (this.deletedIds.has(event.messageId)) return;
    const recorded = this.cardActions.some(
      (prior) =>
        prior.messageId === event.messageId &&
        prior.userId === event.userId &&
        prior.at === event.at,
    );
    if (recorded) return;
    if (this.full()) {
      this.overflow();
      return;
    }
    this.cardActions.push(event);
  }

  /** The refresh to publish for a fetched page; ends the recording. */
  refresh(messages: Message[], hasMore: boolean): MessagesRefresh {
    const refresh = {
      channelId: this.channelId,
      messages,
      hasMore,
      protectedIds: [...this.changedIds],
      deletedIds: [...this.deletedIds],
      updates: [...this.updates.values()],
      cardActions: [...this.cardActions],
    };
    this.latest = true;
    this.clear();
    return refresh;
  }

  private full(): boolean {
    return (
      this.changedIds.size + this.cardActions.length >= RECOVERY_JOURNAL_LIMIT
    );
  }

  private overflow(): void {
    this.clear();
    this.onOverflow();
  }

  private dropCardActions(messageId: number): void {
    this.cardActions = this.cardActions.filter(
      (event) => event.messageId !== messageId,
    );
  }
}
