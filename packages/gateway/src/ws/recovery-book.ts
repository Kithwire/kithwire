import type { ServerFrame } from "@kithwire/chat-core";
import type { Connection } from "./connection";
import { asJoined } from "./state-families";

export type RecipientScopes = ReadonlyMap<Connection, ReadonlyArray<string>>;

// What a writer of one state frame checks and reports: whether it is still
// the latest frame of its family, which frame a recipient gets, and whom it
// tried.
export interface DeliveryState {
  current(): boolean;
  frameFor(connection: Connection): ServerFrame;
  attempted(connection: Connection): void;
  wasAttempted(connection: Connection): boolean;
}

export interface RecoveryLimits {
  // State families retained at once.
  readonly keys: number;
  // Recipients waiting for a retry, over every family.
  readonly recipients: number;
}

export const FIRST_RETRY_DELAY_MS = 100;
const MAX_RETRY_DELAY_MS = 1000;

// initial: the first broadcast of the frame is writing. admitting: its
// unsent recipients are being queued for retry. retrying: only the retry
// worker writes it.
type Phase = "initial" | "admitting" | "retrying";

export interface StateWork {
  readonly key: string;
  version: number;
  frame: ServerFrame;
  channels: ReadonlyArray<string>;
  scopes: RecipientScopes | undefined;
  phase: Phase;
  // A retry of this work is being written.
  busy: boolean;
  // Recipients of the first broadcast not written yet.
  initial: Set<Connection>;
  // Recipients waiting for a retry; they count against limits.recipients.
  pending: Set<Connection>;
  // Recipients the latest writer attempted.
  attempted: Set<Connection>;
  // Recipients that never got the participant.joined this update follows.
  missingJoined: Set<Connection>;
  nextAt: number;
  delay: number;
}

// A writer that is never the latest: its frame is dropped, not retained.
export const neverCurrent = (frame: ServerFrame): DeliveryState => ({
  current: () => false,
  frameFor: () => frame,
  attempted: () => {},
  wasAttempted: () => false,
});

// The latest undelivered frame of each state family and who still needs it.
// Synchronous: every method is one atomic step for the Effect service in
// state-delivery-recovery.ts, which owns waiting and the retry worker.
export class RecoveryBook {
  private readonly work = new Map<string, StateWork>();
  private readonly owners = new WeakMap<DeliveryState, StateWork>();
  private pendingReferences = 0;
  private closed = false;

  constructor(
    private readonly limits: RecoveryLimits,
    // Whether the socket is registered and in one of these channels.
    private readonly reaches: (
      connection: Connection,
      channels: ReadonlyArray<string>,
    ) => boolean,
  ) {}

  get isClosed(): boolean {
    return this.closed;
  }

  stats() {
    return { keys: this.work.size, recipients: this.pendingReferences };
  }

  hasRoomFor(key: string): boolean {
    return this.work.has(key) || this.work.size < this.limits.keys;
  }

  recipientRoom(): number {
    return this.limits.recipients - this.pendingReferences;
  }

  hasPending(): boolean {
    for (const item of this.work.values())
      if (item.pending.size > 0) return true;
    return false;
  }

  // The work a writer's token stands for, while it is the latest one.
  ownerOf(state: DeliveryState | undefined): StateWork | undefined {
    return state?.current() ? this.owners.get(state) : undefined;
  }

  // The new latest frame of a family: replaces what the family was waiting
  // to deliver. `replaced` frees retry capacity.
  supersede(
    key: string,
    frame: ServerFrame,
    channels: ReadonlyArray<string>,
    recipients: ReadonlyArray<Connection>,
    scopes: RecipientScopes | undefined,
  ): { readonly item: StateWork; readonly replaced: boolean } {
    const existing = this.work.get(key);
    if (!existing) {
      const item: StateWork = {
        key,
        version: 0,
        frame,
        channels,
        scopes,
        phase: "initial",
        busy: false,
        initial: new Set(recipients),
        pending: new Set(),
        attempted: new Set(),
        missingJoined: new Set(),
        nextAt: 0,
        delay: FIRST_RETRY_DELAY_MS,
      };
      this.work.set(key, item);
      return { item, replaced: false };
    }
    existing.missingJoined =
      frame.type === "participant.updated"
        ? new Set(recipients.filter(this.missedJoinOf(existing)))
        : new Set();
    this.unqueueAll(existing);
    existing.version++;
    existing.frame = frame;
    existing.channels = channels;
    existing.scopes = scopes;
    existing.initial = new Set(recipients);
    existing.phase = "initial";
    existing.delay = FIRST_RETRY_DELAY_MS;
    return { item: existing, replaced: true };
  }

  token(item: StateWork): DeliveryState {
    const { version, frame } = item;
    const attempted = new Set<Connection>();
    item.attempted = attempted;
    const state: DeliveryState = {
      current: () =>
        !this.closed &&
        this.work.get(item.key) === item &&
        item.version === version,
      frameFor: (connection) =>
        frame.type === "participant.updated" &&
        item.missingJoined.has(connection)
          ? asJoined(frame)
          : frame,
      attempted: (connection) => {
        attempted.add(connection);
        if (!state.current()) return;
        item.initial.delete(connection);
        item.missingJoined.delete(connection);
      },
      wasAttempted: (connection) => attempted.has(connection),
    };
    this.owners.set(state, item);
    return state;
  }

  // The first broadcast ended: its unsent, still reachable recipients become
  // candidates for retry. They stay visible as `initial` until admitted, so a
  // newer participant frame keeps their missing join.
  startAdmitting(
    item: StateWork,
    remaining: ReadonlyArray<Connection>,
  ): ReadonlyArray<Connection> {
    item.phase = "admitting";
    const candidates = remaining.filter((c) => this.live(item, c));
    item.initial = new Set(candidates);
    return candidates;
  }

  admit(item: StateWork, connections: Iterable<Connection>, now: number) {
    for (const connection of connections)
      if (this.live(item, connection) && !item.pending.has(connection)) {
        item.pending.add(connection);
        this.pendingReferences++;
      }
    item.nextAt = now + FIRST_RETRY_DELAY_MS;
  }

  // True when the work was discarded, nothing being left to retry.
  finishAdmitting(item: StateWork): boolean {
    item.phase = "retrying";
    item.initial.clear();
    return item.pending.size === 0 && !item.busy && this.discard(item);
  }

  due(now: number, max: number): ReadonlyArray<StateWork> {
    return [...this.work.values()]
      .filter(
        (item) =>
          item.phase !== "initial" &&
          !item.busy &&
          item.pending.size > 0 &&
          item.nextAt <= now,
      )
      .slice(0, max);
  }

  // A due item may have been replaced or started meanwhile.
  startRetry(item: StateWork) {
    if (
      this.work.get(item.key) !== item ||
      item.phase === "initial" ||
      item.busy
    )
      return undefined;
    item.busy = true;
    return { state: this.token(item), batch: [...item.pending] };
  }

  // A retry ended; `remaining` were not delivered. False when the work moved
  // on meanwhile and nothing changed.
  settle(
    item: StateWork,
    state: DeliveryState,
    batch: ReadonlyArray<Connection>,
    remaining: ReadonlyArray<Connection>,
    now: number,
  ): boolean {
    item.busy = false;
    if (!state.current()) return false;
    const retained = new Set(remaining);
    for (const connection of batch)
      if (!retained.has(connection)) this.unqueue(item, connection);
    item.delay = Math.min(MAX_RETRY_DELAY_MS, item.delay * 2);
    item.nextAt = now + item.delay;
    if (item.pending.size === 0 && item.phase !== "admitting")
      this.discard(item);
    return true;
  }

  // Forgets recipients that left, and work nobody can still receive.
  prune(): void {
    for (const item of this.work.values()) {
      for (const connection of item.pending)
        if (!this.live(item, connection)) this.unqueue(item, connection);
      if (
        item.pending.size === 0 &&
        item.phase !== "admitting" &&
        (item.phase !== "initial" ||
          ![...item.initial].some((c) => this.live(item, c)))
      )
        this.discard(item);
    }
  }

  discard(item: StateWork): boolean {
    if (this.work.get(item.key) !== item) return false;
    this.unqueueAll(item);
    this.work.delete(item.key);
    return true;
  }

  close(): void {
    this.closed = true;
    this.work.clear();
    this.pendingReferences = 0;
  }

  private live(item: StateWork, connection: Connection): boolean {
    return this.reaches(
      connection,
      item.scopes?.get(connection) ?? item.channels,
    );
  }

  // Sockets a superseded participant.joined never reached.
  private missedJoinOf(item: StateWork): (connection: Connection) => boolean {
    const missing = new Set(item.missingJoined);
    if (item.frame.type === "participant.joined")
      for (const connection of [...item.initial, ...item.pending])
        if (!item.attempted.has(connection)) missing.add(connection);
    return (connection) => missing.has(connection);
  }

  private unqueue(item: StateWork, connection: Connection): void {
    if (!item.pending.delete(connection)) return;
    item.missingJoined.delete(connection);
    this.pendingReferences--;
  }

  private unqueueAll(item: StateWork): void {
    this.pendingReferences -= item.pending.size;
    item.pending.clear();
  }
}
