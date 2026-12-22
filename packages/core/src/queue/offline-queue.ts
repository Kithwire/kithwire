import { rethrowAsync } from "../client/deps";
import { StoredSendsDiscardedError } from "../client/errors";
import { DEFAULT_CLIENT_OPTIONS } from "../client/options";
import type { MessageSendFrame } from "../protocol/frames";
import {
  checkMessageSend,
  messageSendProblem,
} from "../protocol/message-send-limits";
import { isQueueEntryKey, queueKeyPrefix } from "../storage/kithwire-keys";
import type { CacheStorage } from "../storage/types";
import type { Transport } from "../transport/types";

export interface QueuedMessage {
  frame: MessageSendFrame;
  addedAt: number;
  /** From when (epoch ms) the send is dropped instead of sent. */
  expiresAt: number;
}

/**
 * A queued send as stored. `order` keeps sends of one millisecond apart;
 * `owner` names the queue that made the send, the only one that may give it
 * up before the gateway answered it.
 */
interface StoredEntry extends QueuedMessage {
  order: number;
  owner: string;
}

export interface OfflineQueueDeps {
  now(): number;
  /** How long a send may wait for its acknowledgement before it is dropped. */
  lifetimeMs(): number;
  /**
   * Receives every storage failure. A failing storage never fails a send:
   * see `enqueue`, `remove`.
   */
  reportError(error: unknown): void;
  /**
   * Receives, once per `open`, how many stored entries were removed because
   * no run could send them. A diagnostic, not a failure; ignored by default.
   */
  reportDiscarded(error: StoredSendsDiscardedError): void;
  /** Names this queue among those sharing the storage; unique by default. */
  owner: string;
}

/** What tells one user's sends apart: the gateway's deduplication key. */
export interface SendIdentity {
  channel_id: string;
  client_msg_id: string;
}

/**
 * The key of a send among one user's. The gateway deduplicates on (channel,
 * sender, `client_msg_id`), so one `client_msg_id` used in two channels is two
 * sends. JSON keeps the parts apart whatever characters they contain.
 */
export function sendKey(send: SendIdentity): string {
  return JSON.stringify([send.channel_id, send.client_msg_id]);
}

const keyOf = (entry: QueuedMessage) => sendKey(entry.frame);
const inOrder = (a: StoredEntry, b: StoredEntry) =>
  a.addedAt - b.addedAt || a.order - b.order;

let queuesMade = 0;
/** Unique among the queues that can share a storage: other tabs, earlier runs. */
const newOwner = () =>
  [Date.now(), queuesMade++, Math.random()]
    .map((part) => part.toString(36))
    .join("-");

/**
 * The message sends the gateway has not answered yet, in the order they were
 * made. A send stays until it is settled, so one the process did not live to
 * see acknowledged is sent again by the next run (the gateway answers a
 * repeated send with the stored message).
 *
 * Sends are held in memory until `open` names the identity they belong to;
 * from then on each is one storage entry under that identity's keys, and no
 * other identity's entries are read, replaced or removed before they expire.
 * The storage may be shared with other clients of the same identity (browser
 * tabs): this queue also sends what they left unanswered, and gives up
 * (`abandon`) only the sends it made itself.
 *
 * Storage is best effort. A storage call that throws is reported and the queue
 * carries on from memory, so the outcome of a send never depends on it.
 */
export class OfflineQueue {
  private entries: StoredEntry[] = [];
  private prefix: string | undefined;
  private nextOrder = 0;
  /** Storage keys of settled sends whose entry could not be removed yet. */
  private unremoved = new Set<string>();
  private readonly now: () => number;
  private readonly lifetimeMs: () => number;
  private readonly reportError: (error: unknown) => void;
  private readonly reportDiscarded: (error: StoredSendsDiscardedError) => void;
  private readonly owner: string;

  constructor(
    private storage: CacheStorage,
    deps: Partial<OfflineQueueDeps> = {},
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.lifetimeMs =
      deps.lifetimeMs ?? (() => DEFAULT_CLIENT_OPTIONS.cache.staleThresholdMs);
    this.reportError = deps.reportError ?? rethrowAsync;
    this.reportDiscarded = deps.reportDiscarded ?? (() => undefined);
    this.owner = deps.owner ?? newOwner();
  }

  /**
   * Binds the queue to `scope` (a `storageScope`) and takes in the sends
   * stored under it that it does not hold yet: they come first, then those
   * made before the identity was known, which are stored now. Opening the
   * scope it is bound to again takes in what other clients stored since.
   * Entries any identity left to expire are removed.
   */
  open(scope: string): void {
    const prefix = queueKeyPrefix(scope);
    if (this.prefix !== undefined && this.prefix !== prefix) this.close();
    const unsaved = this.prefix === undefined;
    const held = this.entries;
    this.prefix = prefix;
    const { entries: stored, unreadable } = this.restore(prefix);
    this.nextOrder = stored.reduce(
      (next, entry) => Math.max(next, entry.order + 1),
      this.nextOrder,
    );
    if (!unsaved) {
      // What storage holds now wins: another client may have queued one of
      // these sends again since, with its own entry.
      const inStorage = new Set(stored.map(keyOf));
      this.entries = [
        ...held.filter((entry) => !inStorage.has(keyOf(entry))),
        ...stored,
      ].sort(inOrder);
    } else {
      const holds = new Set(held.map(keyOf));
      const restored = stored.filter((entry) => !holds.has(keyOf(entry)));
      const saved = held.map((entry) => ({
        ...entry,
        order: this.nextOrder++,
      }));
      this.entries = [...restored, ...saved];
      // Numbered again first, a send is never stored with an unsafe order.
      if (!this.renumberIfExhausted())
        for (const entry of saved) this.write(entry);
    }
    this.renumberIfExhausted();
    // Reported once the queue holds what it restored: a send its subscribers
    // make is queued after those, not overwritten by them.
    if (unreadable > 0)
      this.reportDiscarded(new StoredSendsDiscardedError(unreadable));
  }

  /**
   * Numbers the held sends again from 0, in their order, once the next order
   * would leave the safe-integer range: a restart discards an entry whose
   * order is not a safe integer. Answers whether it did. Only the sends it
   * made itself are stored again: another client's entry stays as that
   * client wrote it.
   */
  private renumberIfExhausted(): boolean {
    if (this.nextOrder <= Number.MAX_SAFE_INTEGER) return false;
    this.entries = this.entries.map((entry, order) => ({ ...entry, order }));
    this.nextOrder = this.entries.length;
    for (const entry of this.entries)
      if (entry.owner === this.owner) this.write(entry);
    return true;
  }

  /** Forgets the sends held in memory and the identity; storage keeps its entries. */
  close(): void {
    this.entries = [];
    this.prefix = undefined;
  }

  /**
   * Adds a send, replacing one already queued for the same channel and
   * `client_msg_id`. When it cannot be stored the failure is reported and the
   * send stays queued in memory: it is sent, but would not survive the process.
   * A send no run could send (see `checkMessageSend`) is not queued: answers
   * whether it was.
   */
  enqueue(send: MessageSendFrame): boolean {
    // Held and stored as JSON carries it, as a later run restores it.
    const checked = checkMessageSend(send);
    if (checked.problem !== undefined) return false;
    this.renumberIfExhausted();
    const addedAt = this.now();
    const entry: StoredEntry = {
      frame: checked.frame,
      addedAt,
      expiresAt: addedAt + this.lifetimeMs(),
      order: this.nextOrder++,
      owner: this.owner,
    };
    this.entries = [
      ...this.entries.filter((other) => keyOf(other) !== keyOf(entry)),
      entry,
    ];
    this.write(entry);
    return true;
  }

  /**
   * Sends every queued frame in order, stopping at the first the transport
   * refuses. Sent frames stay queued until `remove` settles them.
   */
  flush(transport: Pick<Transport, "send">): void {
    for (const key of [...this.unremoved]) this.erase(key);
    for (const entry of this.entries) if (!transport.send(entry.frame)) return;
  }

  /**
   * Settles a send: it is no longer queued, whoever made it. When its stored
   * entry cannot be removed the failure is reported once and the removal is
   * tried again on every later `flush`; this queue never sends it again.
   */
  remove(send: SendIdentity): void {
    const key = sendKey(send);
    const remaining = this.entries.filter((entry) => keyOf(entry) !== key);
    if (remaining.length === this.entries.length) return;
    this.entries = remaining;
    this.eraseEntry(key);
  }

  /** The queued send carrying `ref`. */
  sendOf(ref: string): MessageSendFrame | undefined {
    return this.entries.find((queued) => queued.frame.ref === ref)?.frame;
  }

  /** Removes and returns the frames whose lifetime has passed. */
  takeExpired(): MessageSendFrame[] {
    const now = this.now();
    const expired = this.entries.filter((entry) => entry.expiresAt <= now);
    for (const entry of expired) this.remove(entry.frame);
    return expired.map((entry) => entry.frame);
  }

  peek(): QueuedMessage[] {
    return this.entries.map(({ frame, addedAt, expiresAt }) => ({
      frame,
      addedAt,
      expiresAt,
    }));
  }

  size(): number {
    return this.entries.length;
  }

  /**
   * Gives up every send this queue holds. Those it made itself are removed
   * from storage too; those another client stored stay there for whoever
   * opens the identity next, until the gateway answers them or they expire.
   */
  abandon(): void {
    for (const entry of this.entries)
      if (entry.owner === this.owner && this.storesOwn(entry))
        this.eraseEntry(keyOf(entry));
    this.entries = [];
  }

  /**
   * Whether the stored entry of a send this queue made is still its own:
   * another client may have queued the same send since, and stored its own.
   */
  private storesOwn(entry: StoredEntry): boolean {
    const key = this.prefix + keyOf(entry);
    const read = this.attempt(() => ({ raw: this.storage.getItem(key) }));
    // Whether a later run could send it does not decide whose it is.
    return read !== undefined && ownerOf(read.raw) === this.owner;
  }

  /** Reads the identity's entries, oldest first, and tidies what it passes. */
  private restore(prefix: string): {
    entries: StoredEntry[];
    unreadable: number;
  } {
    const restored: StoredEntry[] = [];
    let unreadable = 0;
    for (const key of this.attempt(() => this.storage.getAllKeys()) ?? []) {
      // A settled send is not taken in again because its entry outlived it.
      if (!isQueueEntryKey(key) || this.unremoved.has(key)) continue;
      const found = this.take(key, prefix);
      if (found === "unreadable") unreadable += 1;
      else if (found) restored.push(found);
    }
    return { entries: restored.sort(inOrder), unreadable };
  }

  /**
   * The entry stored under `key` when it is one of `prefix`'s identity.
   * Removes what nobody will send: that identity's unreadable entries, and
   * the expired ones of any other.
   */
  private take(
    key: string,
    prefix: string,
  ): StoredEntry | "unreadable" | undefined {
    const read = this.attempt(() => ({ raw: this.storage.getItem(key) }));
    if (!read) return undefined;
    const entry = parseEntry(read.raw);
    if (!key.startsWith(prefix)) {
      // Its owner would drop it too; nothing else of another identity goes.
      if (entry && entry.expiresAt <= this.now()) this.erase(key);
      return undefined;
    }
    if (entry && key === prefix + keyOf(entry)) return entry;
    this.erase(key);
    return "unreadable";
  }

  /** Runs one storage call; a failure is reported and answers nothing. */
  private attempt<T>(call: () => T): T | undefined {
    try {
      return call();
    } catch (error) {
      this.reportError(error);
      return undefined;
    }
  }

  private write(entry: StoredEntry): void {
    if (this.prefix === undefined) return;
    const key = this.prefix + keyOf(entry);
    this.unremoved.delete(key);
    this.attempt(() => this.storage.setItem(key, JSON.stringify(entry)));
  }

  private eraseEntry(key: string): void {
    if (this.prefix !== undefined) this.erase(this.prefix + key);
  }

  /** Removes one stored entry; a failure is reported once and retried later. */
  private erase(key: string): void {
    try {
      this.storage.removeItem(key);
      this.unremoved.delete(key);
    } catch (error) {
      if (!this.unremoved.has(key)) this.reportError(error);
      this.unremoved.add(key);
    }
  }
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseEntry(raw: string | null): StoredEntry | undefined {
  const parsed = parseJson(raw);
  return isStoredEntry(parsed) ? parsed : undefined;
}

function ownerOf(raw: string | null): string | undefined {
  const parsed = parseJson(raw);
  return isRecord(parsed) && typeof parsed["owner"] === "string"
    ? parsed["owner"]
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A stored send this queue would send: its numbers are safe integers and its
 * frame keeps within the limits a new send is held to (`messageSendProblem`).
 * The native SDKs, whose transports validate every frame against the
 * gateway's schema, also discard ids that are not UUIDs; here the gateway
 * refuses those (4000), which removes them.
 */
function isStoredEntry(item: unknown): item is StoredEntry {
  if (!isRecord(item)) return false;
  const numbers = [item["addedAt"], item["expiresAt"], item["order"]];
  return (
    numbers.every(Number.isSafeInteger) &&
    typeof item["owner"] === "string" &&
    messageSendProblem(item["frame"]) === undefined
  );
}
