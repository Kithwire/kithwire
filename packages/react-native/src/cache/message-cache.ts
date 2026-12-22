import type { CacheOptions, CacheStorage, Message } from "@kithwire/chat-core";
import { resolveClientOptions } from "@kithwire/chat-core";

const KEY_PREFIX = "kithwire_messages_";
const keyFor = (channelId: string) => `${KEY_PREFIX}${channelId}`;

const MESSAGE_TYPES = new Set(["text", "file", "system", "custom"]);

/** Whether a stored value has the fields every Message reader relies on. */
function isCachedMessage(value: unknown): value is Message {
  if (typeof value !== "object" || value === null) return false;
  const field = (name: string): unknown => Reflect.get(value, name);
  const type = field("type");
  const metadata = field("metadata");
  return (
    typeof field("id") === "number" &&
    [
      "channelId",
      "senderId",
      "clientMsgId",
      "content",
      "createdAt",
      "updatedAt",
    ]
      .map(field)
      .every((text) => typeof text === "string") &&
    typeof field("isDeleted") === "boolean" &&
    typeof type === "string" &&
    MESSAGE_TYPES.has(type) &&
    typeof metadata === "object" &&
    metadata !== null
  );
}

function parseMessages(raw: string): Message[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every(isCachedMessage))
    throw new Error("Cached messages are not a Message array");
  return parsed;
}

/** Called when a channel's cached messages cannot be read; the entry is discarded. */
export type CorruptCacheHandler = (channelId: string, cause: unknown) => void;

/**
 * Recent messages per channel in `CacheStorage`, bounded by
 * `maxMessagesPerChannel` and, least recently used first, `maxChannels`.
 * Channels cached by earlier app launches count towards the bound.
 */
export class MessageCache {
  private accessOrder: string[];
  private readonly limits: Required<CacheOptions>;

  /**
   * `options` are the cache bounds (defaults: the client's); pass the same
   * `cache` options you give the client to keep them in step.
   */
  constructor(
    private readonly storage: CacheStorage,
    options: CacheOptions = {},
    private readonly onCorrupt: CorruptCacheHandler = () => {},
  ) {
    this.limits = resolveClientOptions({ cache: options }).cache;
    this.accessOrder = storage
      .getAllKeys()
      .filter((key) => key.startsWith(KEY_PREFIX))
      .map((key) => key.slice(KEY_PREFIX.length));
  }

  get(channelId: string): Message[] {
    const raw = this.storage.getItem(keyFor(channelId));
    if (raw === null) return [];
    try {
      const messages = parseMessages(raw);
      this.touch(channelId);
      return messages;
    } catch (cause) {
      this.forget(channelId);
      this.onCorrupt(channelId, cause);
      return [];
    }
  }

  set(channelId: string, messages: Message[]): void {
    const kept = messages.slice(-this.limits.maxMessagesPerChannel);
    this.storage.setItem(keyFor(channelId), JSON.stringify(kept));
    this.touch(channelId);
    this.evict();
  }

  append(channelId: string, message: Message): void {
    const current = this.get(channelId);
    const known = current.some(
      (m) =>
        m.clientMsgId === message.clientMsgId ||
        (m.id !== 0 && m.id === message.id),
    );
    if (!known) this.set(channelId, [...current, message]);
  }

  clear(): void {
    for (const key of this.storage.getAllKeys()) {
      if (key.startsWith(KEY_PREFIX)) this.storage.removeItem(key);
    }
    this.accessOrder = [];
  }

  private forget(channelId: string): void {
    this.storage.removeItem(keyFor(channelId));
    this.accessOrder = this.accessOrder.filter((id) => id !== channelId);
  }

  private touch(channelId: string): void {
    this.accessOrder = this.accessOrder.filter((id) => id !== channelId);
    this.accessOrder.push(channelId);
  }

  private evict(): void {
    const { maxChannels } = this.limits;
    while (this.accessOrder.length > maxChannels) {
      const oldest = this.accessOrder.shift();
      if (oldest !== undefined) this.storage.removeItem(keyFor(oldest));
    }
  }
}
