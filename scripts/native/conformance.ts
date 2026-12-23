import {
  ALLOWED_EXTENSIONS,
  MAX_FILE_SIZE,
} from "../../packages/gateway/src/validation/upload-policy";
import { CONFIG_DEFAULTS } from "../../packages/gateway/src/config";
import {
  fcmMessage,
  testMessage,
} from "../../packages/gateway/src/push/notification";
import { parseKithwirePush } from "../../packages/core/src/push/push-payload";
import {
  MESSAGE_RATE_WINDOW_MS,
  STREAM_RATE_WINDOW_MS,
} from "../../packages/gateway/src/rate-limit/rate-limiters";
import {
  MESSAGE_CONTENT_MAX,
  STREAM_TEXT_MAX,
  STREAM_REASONING_MAX,
} from "../../packages/core/src/protocol/limits";
import { messageSendProblem } from "../../packages/core/src/protocol/message-send-limits";
import { readFileSync, writeFileSync } from "node:fs";
import { serverFrameSchemas } from "../../packages/core/src/protocol/server-frame-schemas";
import { buildFuzzCorpus, minimalServerFrame } from "./fuzz-corpus";
import {
  CONNECTION_EVENTS,
  nextConnectionState,
} from "../../packages/core/src/client/connection-state";
import { nextMessageState } from "../../packages/core/src/client/message-state";
import {
  normalizeChannelSummary,
  normalizeMessage,
} from "../../packages/core/src/client/normalize";
import { calcMessageGrouping } from "../../packages/core/src/utils/message-grouping";
import { getMessageType } from "../../packages/core/src/utils/message-type";
import { applyVectorAction as messageReducer } from "../../packages/core/src/collection/vector-actions";
import { SERVER_FRAME_TYPES } from "../../packages/core/src/protocol/decode-server-frame";
import {
  frameSchemas,
  validFrame,
} from "../../packages/gateway/src/validation/schemas";
import {
  channelListReducer,
  type ChannelListAction,
  resolveChannelTitle,
} from "../../packages/core/src/channel/channel-list-reducer";
import type { ChannelSummary } from "../../packages/core/src/types/channel";
import type { Message } from "../../packages/core/src/types/message";
import type { MessageSendFrame } from "../../packages/core/src/protocol/frames";
import {
  isQueueEntryKey,
  queueKeyPrefix,
  storageScope,
  type StorageIdentity,
} from "../../packages/core/src/storage/kithwire-keys";
import { MemoryCacheAdapter } from "../../packages/core/src/storage/memory-cache-adapter";
import {
  OfflineQueue,
  sendKey,
} from "../../packages/core/src/queue/offline-queue";
import { RETRYABLE_SEND_ERRORS } from "../../packages/core/src/client/frame-handler";
import type { VectorAction as MessageAction } from "../../packages/core/src/collection/vector-actions";

const channel = "aaaaaaaa-0000-4000-8000-000000000001";
const uuid = "11111111-1111-4111-8111-111111111111";
const date = "2026-09-19T00:00:00.000Z";
const base: Message = {
  id: 10,
  channelId: channel,
  senderId: "alice",
  type: "text",
  content: "hello",
  metadata: {},
  clientMsgId: uuid,
  createdAt: date,
  updatedAt: date,
  isDeleted: false,
  sendingStatus: "sent",
};
const msg = (v: Partial<Message> = {}): Message => ({ ...base, ...v });
const optimistic = msg({ id: 0, sendingStatus: "pending" });
const stream = {
  channelId: channel,
  streamId: uuid,
  senderId: "alice",
  kind: "text" as const,
  text: "hello",
};
const placeholder = msg({
  id: 0,
  metadata: { agent: true, stream: { text: "hello" } },
  sendingStatus: "pending",
});
const cases: Array<{
  name: string;
  initial: Message[];
  action: MessageAction;
}> = [
  {
    name: "add_pending",
    initial: [],
    action: { type: "add_pending", message: optimistic },
  },
  {
    name: "ack",
    initial: [optimistic],
    action: { type: "ack", clientMsgId: uuid, id: 10, createdAt: date },
  },
  {
    name: "fail",
    initial: [optimistic],
    action: { type: "fail", clientMsgId: uuid },
  },
  {
    name: "retry",
    initial: [msg({ sendingStatus: "failed" })],
    action: { type: "retry", clientMsgId: uuid },
  },
  {
    name: "optimistic_final",
    initial: [optimistic],
    action: { type: "new", message: base },
  },
  {
    name: "duplicate_server_id",
    initial: [base],
    action: { type: "new", message: base },
  },
  {
    name: "out_of_order",
    initial: [msg({ id: 20, clientMsgId: "later" })],
    action: { type: "new", message: base },
  },
  {
    name: "updated",
    initial: [base],
    action: {
      type: "updated",
      id: 10,
      content: "edited",
      metadata: {},
      updatedAt: date,
    },
  },
  { name: "deleted", initial: [base], action: { type: "deleted", id: 10 } },
  {
    name: "prepend_dedup",
    initial: [base],
    action: {
      type: "prepend",
      messages: [base, msg({ id: 1, clientMsgId: "earlier" })],
    },
  },
  { name: "set", initial: [], action: { type: "set", messages: [base] } },
  { name: "stream", initial: [], action: { type: "stream", update: stream } },
  {
    name: "stream_replacement",
    initial: [placeholder],
    action: { type: "new", message: base },
  },
  {
    name: "stream_foreign_sender",
    initial: [placeholder],
    action: {
      type: "stream",
      update: { ...stream, senderId: "bob", text: "forged" },
    },
  },
  {
    name: "stream_late_snapshot",
    initial: [base],
    action: { type: "stream", update: stream },
  },
  {
    name: "stream_ended",
    initial: [placeholder],
    action: {
      type: "stream_ended",
      channelId: channel,
      streamId: uuid,
      senderId: "alice",
    },
  },
  {
    name: "stream_foreign_end",
    initial: [placeholder],
    action: {
      type: "stream_ended",
      channelId: channel,
      streamId: uuid,
      senderId: "bob",
    },
  },
  {
    name: "clear_streams",
    initial: [
      placeholder,
      msg({ id: 0, clientMsgId: "ordinary", sendingStatus: "pending" }),
    ],
    action: { type: "clear_streams" },
  },
  {
    name: "card_actioned",
    initial: [msg({ type: "custom" })],
    action: {
      type: "card_actioned",
      event: {
        channelId: channel,
        messageId: 10,
        userId: "bob",
        action: "approve",
        data: {},
        at: date,
      },
    },
  },
  {
    name: "reconcile",
    initial: [base],
    action: { type: "reconcile", messages: [msg({ content: "edited" })] },
  },
];
// Stream timestamps are wall-clock UI details; omit them from reducer comparisons.
const project = (messages: Message[]) =>
  messages.map(({ createdAt, updatedAt, ...m }) => m);
const sample = (schema: any, key = ""): any => {
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf) return sample(schema.anyOf[0], key);
  if (schema.type === "object")
    return Object.fromEntries(
      (schema.required ?? []).map((k: string) => [
        k,
        sample(schema.properties[k], k),
      ]),
    );
  if (schema.type === "array") return [];
  if (schema.type === "integer") return Math.max(schema.minimum ?? 1, 1);
  if (schema.pattern) return uuid;
  return key === "channel_id" ? channel : key === "ref" ? "ref-1" : "example";
};
const frames = Object.entries(frameSchemas).flatMap(
  ([type, schema]: [string, any]) => {
    const valid = { ...sample(schema), type };
    return [
      valid,
      { ...valid, unexpected: true },
      { ...valid, channel_id: "bad" },
    ].map((frame) => ({
      frame,
      valid: validFrame(frame),
      errorCode: validFrame(frame) ? null : 4000,
    }));
  },
);
const send = {
  type: "message.send",
  ref: "ref-1",
  channel_id: channel,
  client_msg_id: uuid,
};
for (const frame of [
  { ...send, content: "x".repeat(5001) },
  { ...send, custom_type: "x".repeat(65) },
  { ...send, msg_type: "system" },
  { ...send, metadata: { text: "😀".repeat(2560) } },
  { ...send, content: "😀".repeat(5000) },
  { type: "read.update", channel_id: channel, last_read_msg_id: "42" },
])
  frames.push({
    frame,
    valid: validFrame(frame),
    errorCode: validFrame(frame) ? null : 4000,
  });
const serverTypes = SERVER_FRAME_TYPES;
const raw = {
  id: "42",
  channel_id: channel,
  sender_id: "alice",
  type: "text",
  content: "hello",
  metadata: {},
  client_msg_id: uuid,
  created_at: date,
  updated_at: date,
  is_deleted: false,
};
/** One identity's storage names, a send's key among its sends, and a stored send. */
const identityStorage = (() => {
  const identities: StorageIdentity[] = [
    {
      gatewayUrl: "https://chat.example.com/chat/v1",
      applicationId: "demo",
      userId: "alice",
    },
    {
      gatewayUrl: "https://chat.example.com/chat/v1//",
      applicationId: "demo",
      userId: "alice",
    },
    { gatewayUrl: "https://chat.example.com/chat/v1", userId: "alice" },
    {
      gatewayUrl: "http://localhost:3100",
      applicationId: "demo",
      userId: "bob",
    },
    {
      gatewayUrl: "http://localhost:3100",
      applicationId: 'a"b',
      userId: "c\\d/é",
    },
    // One gateway spelled two ways: one scope.
    { gatewayUrl: "HTTPS://Chat.Example.com:443/", userId: "carol" },
    { gatewayUrl: "https://chat.example.com", userId: "carol" },
  ];
  if (storageScope(identities[5]!) !== storageScope(identities[6]!))
    throw new Error(
      "identityStorage: one gateway spelled two ways is two scopes",
    );
  const scope = storageScope(identities[0]!);
  const frame: MessageSendFrame = {
    type: "message.send",
    ref: uuid,
    channel_id: channel,
    client_msg_id: uuid,
    msg_type: "text",
    content: "hello",
    metadata: {},
  };
  const storage = new MemoryCacheAdapter();
  const queue = new OfflineQueue(storage, {
    now: () => 1_000,
    lifetimeMs: () => 86_400_000,
    owner: "owner-1",
    reportError: (error) => {
      throw error;
    },
  });
  queue.open(scope);
  queue.enqueue(frame);
  const [key] = storage.getAllKeys();
  const restore = (() => {
    const at = (n: number) => `${uuid.slice(0, -1)}${n}`;
    const send = (n: number, fields: object = {}) => ({
      ...frame,
      ref: at(n),
      client_msg_id: at(n),
      content: `send ${n}`,
      ...fields,
    });
    const stored = (sent: object, fields: string) =>
      `{"frame":${JSON.stringify(sent)},"addedAt":1000,"expiresAt":86401000,${fields},"owner":"earlier"}`;
    let nested: object = {};
    for (let level = 0; level < 32; level += 1) nested = { next: nested };
    const entries = [
      // Longer than the gateway's content limit.
      stored(send(1, { content: "x".repeat(5001) }), `"order":0`),
      // An order no clock or counter reaches, at the limit of a 64-bit integer.
      stored(send(2), `"order":9223372036854775807`),
      // The last order a safe integer holds: valid, and the queue numbers
      // its sends again before the next one would pass it.
      stored(send(3), `"order":9007199254740991`),
      // Metadata over its 10 KiB cap, in a frame over the socket's 64 KiB.
      stored(send(4, { metadata: { blob: "x".repeat(70_000) } }), `"order":3`),
      // The reserved key only the gateway writes.
      stored(send(5, { metadata: { _actions: [] } }), `"order":4`),
      // Metadata nested deeper than 32 levels.
      stored(send(6, { metadata: nested }), `"order":5`),
      // A frame over the socket's 64 KiB.
      stored(send(7, { custom_type: "c".repeat(66_000) }), `"order":6`),
    ].map((raw, n) => ({
      key: `${queueKeyPrefix(scope)}${sendKey(send(n + 1))}`,
      raw,
    }));
    const restored = new MemoryCacheAdapter();
    for (const entry of entries) restored.setItem(entry.key, entry.raw);
    const reported: string[] = [];
    const next = new OfflineQueue(restored, {
      now: () => 1_000,
      lifetimeMs: () => 86_400_000,
      owner: "next",
      reportError: (error) => {
        throw error;
      },
      reportDiscarded: (error) => reported.push(error.message),
    });
    next.open(scope);
    const frames = next.peek().map((item) => item.frame);
    const remainingKeys = restored.getAllKeys();
    // A send made after the restore: stored orders stay safe integers.
    const sentAfter = send(8);
    next.enqueue(sentAfter);
    const storedOrders = restored
      .getAllKeys()
      .map((key) => ({
        key,
        order: (JSON.parse(restored.getItem(key)!) as { order: number }).order,
      }))
      .sort((a, b) => a.order - b.order);
    return {
      scope,
      now: 1_000,
      entries,
      frames,
      reported,
      remainingKeys,
      sentAfter,
      storedOrders,
    };
  })();
  return {
    scopes: identities.map((identity) => ({
      gatewayUrl: identity.gatewayUrl,
      applicationId: identity.applicationId ?? null,
      userId: identity.userId,
      scope: storageScope(identity),
      queueKeyPrefix: queueKeyPrefix(storageScope(identity)),
    })),
    sendKeys: [
      { channel_id: channel, client_msg_id: uuid },
      { channel_id: 'a"b', client_msg_id: "c\\d/é" },
    ].map((send) => ({ ...send, key: sendKey(send) })),
    queueEntryKeys: [
      `${queueKeyPrefix(scope)}${sendKey(frame)}`,
      "kithwire_queue",
      "kithwire_queue_x",
      "kithwire_meta",
      `kithwire_messages_${channel}`,
    ].map((key) => ({ key, isQueueEntry: isQueueEntryKey(key) })),
    storedSend: {
      scope,
      frame,
      now: 1_000,
      lifetimeMs: 86_400_000,
      owner: "owner-1",
      key,
      entry: JSON.parse(storage.getItem(key!)!),
    },
    retryableSendErrors: [...RETRYABLE_SEND_ERRORS],
    /** Stored sends of which only the last is valid: one report, one send. */
    invalidThenValidRestore: restore,
  };
})();
/**
 * Message content is counted in UTF-16 code units, as the gateway counts it:
 * an astral character (an emoji) is two units, so 2,500 emoji fill the limit.
 */
const messageContent = (() => {
  const emoji = "\u{1F600}";
  const cases = [
    {
      name: "5,000 ASCII characters",
      content: "x".repeat(5000),
      accepted: true,
    },
    {
      name: "5,001 ASCII characters",
      content: "x".repeat(5001),
      accepted: false,
    },
    {
      name: "2,500 emoji: 5,000 units",
      content: emoji.repeat(2500),
      accepted: true,
    },
    {
      name: "2,501 emoji: 5,002 units, 2,501 code points",
      content: emoji.repeat(2501),
      accepted: false,
    },
    {
      name: "4,999 ASCII characters and an emoji: 5,001 units, 5,000 code points",
      content: `${"x".repeat(4999)}${emoji}`,
      accepted: false,
    },
  ];
  for (const { name, content, accepted } of cases) {
    const frame = {
      type: "message.send",
      ref: "11111111-1111-4111-8111-111111111111",
      channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
      client_msg_id: "11111111-1111-4111-8111-111111111112",
      msg_type: "text",
      content,
    };
    if ((messageSendProblem(frame) === undefined) !== accepted)
      throw new Error(`messageContent vector disagrees with the SDK: ${name}`);
  }
  return { maxUtf16Units: MESSAGE_CONTENT_MAX, cases };
})();
/**
 * The gateway's message.send rules as a client can check them: its schema
 * (known fields, UUID ids, a message id as parent_id, ref and custom_type
 * lengths in code points), its body rules (files over REST, text needs
 * content) and storable text. Every SDK refuses a new or restored send the
 * gateway would refuse.
 */
const messageSendBodies = (() => {
  const emoji = "\u{1F600}";
  const base = {
    type: "message.send",
    ref: "11111111-1111-4111-8111-111111111111",
    channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
    client_msg_id: "11111111-1111-4111-8111-111111111112",
    msg_type: "text",
    content: "hello",
  };
  const attachment = {
    storage_key: "k",
    file_name: "f",
    mime_type: "text/plain",
    file_size: 1,
  };
  const changes: Array<[string, Record<string, unknown>, boolean]> = [
    ["a text message", {}, true],
    // An undefined field is left out of the frame's JSON.
    ["a text message without msg_type", { msg_type: undefined }, true],
    [
      "empty text without msg_type",
      { msg_type: undefined, content: "" },
      false,
    ],
    ["a null msg_type", { msg_type: null }, false],
    [
      "a custom message without content",
      { msg_type: "custom", content: undefined },
      true,
    ],
    [
      "a custom message with empty content",
      { msg_type: "custom", content: "" },
      true,
    ],
    [
      "a custom type of 64 characters",
      { msg_type: "custom", custom_type: "a".repeat(64) },
      true,
    ],
    [
      "a custom type of 64 emoji: 128 units",
      { msg_type: "custom", custom_type: emoji.repeat(64) },
      true,
    ],
    ["a ref of 128 emoji: 256 units", { ref: emoji.repeat(128) }, true],
    ["a parent id as a number", { parent_id: 12 }, true],
    ["a parent id as a decimal string", { parent_id: "12" }, true],
    ["the largest parent id", { parent_id: 9007199254740991 }, true],
    ["an empty attachments list", { attachments: [] }, true],
    [
      "an upper-case channel id",
      { channel_id: "AAAAAAAA-0000-4000-8000-000000000001" },
      true,
    ],
    ["metadata", { metadata: { a: [1, { b: null }] } }, true],
    ["empty text", { content: "" }, false],
    ["a file message", { msg_type: "file" }, false],
    ["an attachment", { attachments: [attachment] }, false],
    ["a message type the gateway does not know", { msg_type: "system" }, false],
    [
      "a custom type of 65 characters",
      { msg_type: "custom", custom_type: "a".repeat(65) },
      false,
    ],
    [
      "a custom type of 65 emoji",
      { msg_type: "custom", custom_type: emoji.repeat(65) },
      false,
    ],
    ["an empty custom type", { msg_type: "custom", custom_type: "" }, false],
    ["a ref of 129 characters", { ref: "r".repeat(129) }, false],
    ["an empty ref", { ref: "" }, false],
    ["a field the gateway does not know", { sender_id: "alice" }, false],
    ["a channel id that is not a UUID", { channel_id: "channel-1" }, false],
    ["a client_msg_id that is not a UUID", { client_msg_id: "c-1" }, false],
    ["a parent id of 0", { parent_id: 0 }, false],
    ["a fractional parent id", { parent_id: 1.5 }, false],
    ["a parent id past 2^53 - 1", { parent_id: 9007199254740992 }, false],
    ["a parent id string with a leading zero", { parent_id: "012" }, false],
    ["a NUL in content", { content: "a\u0000b" }, false],
    ["a NUL in a metadata key", { metadata: { "a\u0000": 1 } }, false],
    ["metadata that is a list", { metadata: [1] }, false],
  ];
  const json = (change: Record<string, unknown>) =>
    JSON.stringify({ ...base, ...change });
  // Frames as a client reads them from storage: JSON text, which no JSON.stringify writes.
  const texts: Array<[string, string, boolean]> = [
    [
      "a parent id written 12.0",
      json({ parent_id: 1234 }).replace("1234", "12.0"),
      true,
    ],
    [
      "a UUID followed by a line ending",
      json({ client_msg_id: `${base.client_msg_id}\n` }),
      false,
    ],
    [
      // 13,213 bytes as the gateway writes each number: 100000000000000000000.
      "metadata of 600 numbers 1e20",
      json({ metadata: { samples: Array(600).fill(1e20) } }),
      false,
    ],
    [
      // 6,013 bytes as the gateway writes each number: 1.
      "metadata of 3,000 numbers written 1.0",
      json({ metadata: { samples: Array(3000).fill(1) } }).replaceAll(
        /([[,])1(?=[,\]])/g,
        "$11.0",
      ),
      true,
    ],
  ];
  const cases = [
    ...changes.map(([name, change, accepted]) => ({
      name,
      json: json(change),
      accepted,
    })),
    ...texts.map(([name, text, accepted]) => ({ name, json: text, accepted })),
  ];
  for (const { name, json: text, accepted } of cases)
    if ((messageSendProblem(JSON.parse(text)) === undefined) !== accepted)
      throw new Error(
        `messageSendBodies vector disagrees with the SDK: ${name}`,
      );
  return { cases };
})();
const channelListReducers = (() => {
  const chA = "aaaaaaaa-0000-4000-8000-000000000001";
  const chB = "bbbbbbbb-0000-4000-8000-000000000002";
  const chC = "cccccccc-0000-4000-8000-000000000003";
  const t1 = "2026-09-19T00:01:00.000Z";
  const t2 = "2026-09-19T00:02:00.000Z";
  const t3 = "2026-09-19T00:03:00.000Z";
  const alice = {
    userId: "alice",
    role: "member",
    metadata: {},
    joinedAt: t1,
    isOnline: false,
    presenceKnown: false,
    isAgent: false,
  };
  const bob = {
    userId: "bob",
    role: "member",
    metadata: {},
    joinedAt: t1,
    isOnline: false,
    presenceKnown: false,
    isAgent: false,
  };
  const summary = (
    id: string,
    overrides: Partial<ChannelSummary> = {},
  ): ChannelSummary => ({
    id,
    type: "direct",
    status: "active",
    participants: [bob, alice],
    participantCount: 2,
    metadata: {},
    createdAt: t1,
    updatedAt: t1,
    lastActivityAt: t1,
    unreadCount: 0,
    unreadCountCapped: false,
    myCapabilities: ["channel.read", "message.send"],
    ...overrides,
  });
  const m10 = msg({
    id: 10,
    channelId: chA,
    senderId: "bob",
    createdAt: t2,
    updatedAt: t2,
  });
  const m15A = msg({
    id: 15,
    channelId: chA,
    senderId: "bob",
    createdAt: t3,
    updatedAt: t3,
  });
  const m20 = msg({
    id: 20,
    channelId: chB,
    senderId: "bob",
    createdAt: t3,
    updatedAt: t3,
  });
  const listCases: Array<{
    name: string;
    initial: ChannelSummary[];
    action: ChannelListAction;
  }> = [
    {
      name: "replace_sorts_by_last_activity_desc",
      initial: [],
      action: {
        type: "replace",
        channels: [
          summary(chA, { lastActivityAt: t1 }),
          summary(chB, { lastActivityAt: t2 }),
        ],
      },
    },
    {
      name: "append_page_keeps_newer_live_entry",
      initial: [
        summary(chA, { lastActivityAt: t3, lastMessage: m15A, unreadCount: 3 }),
      ],
      action: {
        type: "append_page",
        channels: [
          summary(chA, { lastActivityAt: t1, unreadCount: 0 }),
          summary(chC, { lastActivityAt: t2 }),
        ],
      },
    },
    {
      name: "reconcile_page_applies_server_deletion_correction_with_monotonic_read",
      initial: [
        summary(chA, {
          lastActivityAt: t3,
          lastMessage: { ...m15A, isDeleted: true, content: "" },
          lastReadMsgId: 10,
          unreadCount: 2,
        }),
        summary(chC, { lastActivityAt: t1 }),
      ],
      action: {
        type: "reconcile_page",
        channels: [
          summary(chA, {
            lastActivityAt: t2,
            lastMessage: m10,
            lastReadMsgId: 8,
            unreadCount: 1,
          }),
        ],
      },
    },
    {
      name: "message_new_bumps_channel_and_increments_unread",
      initial: [
        summary(chA, { lastActivityAt: t2 }),
        summary(chB, { lastActivityAt: t1, unreadCount: 1 }),
      ],
      action: {
        type: "message_new",
        message: m20,
        currentUserId: "alice",
      },
    },
    {
      name: "message_new_out_of_order_increments_unread_without_replacing_last",
      initial: [
        summary(chA, { lastActivityAt: t3, lastMessage: m15A, unreadCount: 1 }),
      ],
      action: {
        type: "message_new",
        message: m10,
        currentUserId: "alice",
      },
    },
    {
      name: "message_new_hidden_by_visible_to_ignored",
      initial: [summary(chA, { lastActivityAt: t1, unreadCount: 0 })],
      action: {
        type: "message_new",
        message: msg({
          id: 14,
          channelId: chA,
          senderId: "bob",
          metadata: { visible_to: ["carol"] },
          createdAt: t2,
          updatedAt: t2,
        }),
        currentUserId: "alice",
      },
    },
    {
      name: "message_new_own_sender_does_not_increment_unread",
      initial: [summary(chA, { lastActivityAt: t1, unreadCount: 2 })],
      action: {
        type: "message_new",
        message: msg({
          id: 15,
          channelId: chA,
          senderId: "alice",
          createdAt: t2,
          updatedAt: t2,
        }),
        currentUserId: "alice",
      },
    },
    {
      name: "message_new_caps_unread_at_99",
      initial: [
        summary(chA, {
          lastActivityAt: t1,
          unreadCount: 99,
          unreadCountCapped: false,
        }),
      ],
      action: {
        type: "message_new",
        message: m10,
        currentUserId: "alice",
      },
    },
    {
      name: "message_new_system_does_not_increment_unread",
      initial: [summary(chA, { lastActivityAt: t1, unreadCount: 0 })],
      action: {
        type: "message_new",
        message: msg({
          id: 12,
          channelId: chA,
          senderId: "bob",
          type: "system",
          createdAt: t2,
          updatedAt: t2,
        }),
        currentUserId: "alice",
      },
    },
    {
      name: "read_updated_clears_unread_when_caught_up",
      initial: [
        summary(chA, {
          lastActivityAt: t2,
          lastMessage: m10,
          unreadCount: 5,
          unreadCountCapped: false,
        }),
      ],
      action: {
        type: "read_updated",
        channelId: chA,
        userId: "alice",
        lastReadMsgId: 10,
        currentUserId: "alice",
      },
    },
    {
      name: "read_updated_other_user_ignored",
      initial: [
        summary(chA, { lastActivityAt: t2, lastMessage: m10, unreadCount: 5 }),
      ],
      action: {
        type: "read_updated",
        channelId: chA,
        userId: "bob",
        lastReadMsgId: 10,
        currentUserId: "alice",
      },
    },
    {
      name: "message_updated_edits_last_message",
      initial: [summary(chA, { lastActivityAt: t2, lastMessage: m10 })],
      action: {
        type: "message_updated",
        channelId: chA,
        messageId: 10,
        content: "edited",
        metadata: { k: 1 },
        updatedAt: t3,
      },
    },
    {
      name: "message_updated_older_timestamp_ignored",
      initial: [
        summary(chA, {
          lastActivityAt: t3,
          lastMessage: { ...m10, content: "newer", updatedAt: t3 },
        }),
      ],
      action: {
        type: "message_updated",
        channelId: chA,
        messageId: 10,
        content: "stale",
        metadata: {},
        updatedAt: t1,
      },
    },
    {
      name: "message_deleted_marks_last_message_deleted",
      initial: [summary(chA, { lastActivityAt: t2, lastMessage: m10 })],
      action: {
        type: "message_deleted",
        channelId: chA,
        messageId: 10,
      },
    },
    {
      name: "capabilities_without_read_removes_channel",
      initial: [summary(chA), summary(chB)],
      action: {
        type: "capabilities",
        channelId: chA,
        capabilities: [],
      },
    },
    {
      name: "participant_joined_updates_existing_without_inflating_count",
      initial: [summary(chA)],
      action: {
        type: "participant_joined",
        channelId: chA,
        participant: {
          ...bob,
          role: "admin",
          metadata: { agent: true },
          isAgent: true,
        },
      },
    },
    {
      name: "participant_updated_refreshes_role_and_agent",
      initial: [summary(chA)],
      action: {
        type: "participant_updated",
        channelId: chA,
        participant: {
          ...bob,
          role: "assistant",
          metadata: { agent: true },
          isAgent: true,
        },
      },
    },
    {
      name: "participant_left_self_removes_channel",
      initial: [summary(chA), summary(chB)],
      action: {
        type: "participant_left",
        channelId: chA,
        userId: "alice",
        currentUserId: "alice",
      },
    },
    {
      name: "participant_left_other_decrements_count",
      initial: [summary(chA)],
      action: {
        type: "participant_left",
        channelId: chA,
        userId: "bob",
        currentUserId: "alice",
      },
    },
    {
      name: "participant_left_duplicate_is_idempotent",
      initial: [summary(chA, { participants: [alice], participantCount: 1 })],
      action: {
        type: "participant_left",
        channelId: chA,
        userId: "bob",
        currentUserId: "alice",
      },
    },
    {
      name: "upsert_and_remove",
      initial: [summary(chA, { lastActivityAt: t1 })],
      action: {
        type: "upsert",
        channel: summary(chB, { lastActivityAt: t3 }),
      },
    },
    {
      name: "remove_channel",
      initial: [summary(chA), summary(chB)],
      action: { type: "remove", channelId: chA },
    },
    {
      name: "equal_instant_different_offsets_sorts_by_id_desc",
      initial: [],
      action: {
        type: "replace",
        channels: [
          summary(chA, { lastActivityAt: "2026-09-19T00:02:00.000Z" }),
          summary(chB, { lastActivityAt: "2026-09-19T02:02:00.000+02:00" }),
        ],
      },
    },
    {
      name: "message_new_higher_id_earlier_timestamp_matches_sql",
      initial: [
        summary(chA, { lastActivityAt: t3, lastMessage: m10, unreadCount: 0 }),
      ],
      action: {
        type: "message_new",
        message: msg({
          id: 11,
          channelId: chA,
          senderId: "bob",
          createdAt: t2,
          updatedAt: t2,
        }),
        currentUserId: "alice",
      },
    },
    {
      name: "reset_empties_list",
      initial: [summary(chA), summary(chB)],
      action: { type: "reset" },
    },
  ];
  return listCases.map((c) => ({
    ...c,
    expected: channelListReducer(c.initial, c.action),
  }));
})();
const channelTitles = (() => {
  const mk = (userId: string, nickname?: string) => ({
    userId,
    role: "member",
    metadata: {},
    joinedAt: date,
    isOnline: false,
    presenceKnown: false,
    isAgent: false,
    ...(nickname ? { nickname } : {}),
  });
  const cases = [
    {
      name: "prefers_metadata_name",
      metadata: { name: "  Support Desk  ", title: "Ignored" },
      participants: [mk("alice", "Alice"), mk("bob", "Bob")],
      participantCount: 2,
      currentUserId: "alice",
    },
    {
      name: "falls_back_to_metadata_title",
      metadata: { name: "   ", title: "Billing" },
      participants: [mk("alice", "Alice"), mk("bob", "Bob")],
      participantCount: 2,
      currentUserId: "alice",
    },
    {
      name: "joins_multiple_peers_up_to_3_with_overflow",
      metadata: {},
      participants: [
        mk("alice", "Alice"),
        mk("bob", "Bob"),
        mk("carol", "Carol"),
        mk("dave", "Dave"),
        mk("eve", "Eve"),
      ],
      participantCount: 5,
      currentUserId: "alice",
    },
    {
      name: "truncated_11_member_channel_omitting_self_shows_plus_7",
      metadata: {},
      participants: Array.from({ length: 10 }, (_, i) =>
        mk(`peer-${i}`, `Peer ${i}`),
      ),
      participantCount: 11,
      currentUserId: "alice",
    },
    {
      name: "falls_back_when_only_self",
      metadata: {},
      participants: [mk("alice", "Alice")],
      participantCount: 1,
      currentUserId: "alice",
    },
  ];
  return cases.map((c) => ({
    ...c,
    expected: resolveChannelTitle(
      {
        metadata: c.metadata,
        participants: c.participants,
        participantCount: c.participantCount,
      },
      c.currentUserId,
    ),
  }));
})();
const invalidChannelSummaries = (() => {
  const validBase = {
    id: channel,
    type: "direct",
    status: "active",
    created_at: date,
    updated_at: date,
    participants: [
      {
        user_id: "bob",
        role: "member",
        metadata: {},
        joined_at: date,
      },
    ],
    last_message: {
      id: 1,
      channel_id: channel,
      sender_id: "bob",
      type: "text",
      content: "hello",
      metadata: {},
      client_msg_id: uuid,
      created_at: date,
      updated_at: date,
      is_deleted: false,
      sender: { userId: "bob", nickname: "Bob" },
      attachments: [],
    },
  };
  const cases: Array<{ name: string; payload: Record<string, unknown> }> = [
    {
      name: "participant_left_at_number",
      payload: {
        ...validBase,
        participants: [{ ...validBase.participants[0], left_at: 77 }],
      },
    },
    {
      name: "participant_missing_joined_at",
      payload: {
        ...validBase,
        participants: [{ user_id: "bob", role: "member", metadata: {} }],
      },
    },
    {
      name: "participant_is_online_string",
      payload: {
        ...validBase,
        participants: [{ ...validBase.participants[0], is_online: "yes" }],
      },
    },
    {
      name: "participant_nickname_number",
      payload: {
        ...validBase,
        participants: [{ ...validBase.participants[0], nickname: 99 }],
      },
    },
    {
      name: "last_message_invalid_type",
      payload: {
        ...validBase,
        last_message: { ...validBase.last_message, type: "bogus" },
      },
    },
    {
      name: "last_message_updated_at_number",
      payload: {
        ...validBase,
        last_message: { ...validBase.last_message, updated_at: 77 },
      },
    },
    {
      name: "last_message_client_msg_id_number",
      payload: {
        ...validBase,
        last_message: { ...validBase.last_message, client_msg_id: 5 },
      },
    },
    {
      name: "last_message_sender_number",
      payload: {
        ...validBase,
        last_message: { ...validBase.last_message, sender: 42 },
      },
    },
    {
      name: "last_message_sender_missing_userId",
      payload: {
        ...validBase,
        last_message: {
          ...validBase.last_message,
          sender: { nickname: "Bob" },
        },
      },
    },
    {
      name: "last_message_sender_missing_nickname",
      payload: {
        ...validBase,
        last_message: {
          ...validBase.last_message,
          sender: { userId: "bob" },
        },
      },
    },
    {
      name: "last_message_sender_null_nickname",
      payload: {
        ...validBase,
        last_message: {
          ...validBase.last_message,
          sender: { userId: "bob", nickname: null },
        },
      },
    },
    {
      name: "last_message_conflicting_msg_type_invalid",
      payload: {
        ...validBase,
        last_message: {
          ...validBase.last_message,
          type: "text",
          msg_type: "invalid",
        },
      },
    },
    {
      name: "last_message_conflicting_msg_type_alias",
      payload: {
        ...validBase,
        last_message: {
          ...validBase.last_message,
          type: "text",
          msg_type: "file",
        },
      },
    },
    {
      name: "last_message_attachment_file_name_number",
      payload: {
        ...validBase,
        last_message: {
          ...validBase.last_message,
          attachments: [
            {
              storage_key: "k",
              file_name: 42,
              mime_type: "text/plain",
              file_size: 10,
            },
          ],
        },
      },
    },
    {
      name: "last_message_attachment_missing_fields",
      payload: {
        ...validBase,
        last_message: {
          ...validBase.last_message,
          attachments: [{ file_name: "a.txt" }],
        },
      },
    },
    {
      name: "last_message_parent_id_invalid",
      payload: {
        ...validBase,
        last_message: { ...validBase.last_message, parent_id: 0 },
      },
    },
  ];
  // Verify TypeScript rejects every single vector during fixture generation.
  normalizeChannelSummary(validBase);
  for (const c of cases) {
    let rejected = false;
    try {
      normalizeChannelSummary(c.payload);
    } catch {
      rejected = true;
    }
    if (!rejected) {
      throw new Error(
        `TS normalizeChannelSummary unexpectedly accepted invalid vector: ${c.name}`,
      );
    }
  }
  return cases;
})();
// The `kithwire` data value of a push as the gateway writes it, others a
// newer gateway could send, and ones that are not Kithwire's.
const pushes = (() => {
  const to = { applicationId: "app", userId: "alice" };
  const sent = fcmMessage(
    "token",
    "android",
    {
      ...to,
      channelId: channel,
      messageId: 42,
      senderId: "bob",
      senderName: "Bob",
      senderIsAgent: false,
      channelMetadata: null,
      type: "text",
      content: "hello",
      fileName: null,
    },
    { title: "Bob", body: 'He said "hi" \u{1F44B}' },
  ).data["kithwire"]!;
  const wire = JSON.parse(sent) as Record<string, unknown>;
  const { title: _, ...untitled } = wire;
  const vectors: Array<[name: string, kithwire: string]> = [
    ["a new Message", sent],
    ["no content", JSON.stringify({ ...wire, title: "New message", body: "" })],
    ["a test", testMessage("token", "ios", to).data["kithwire"]!],
    [
      "a type and a field from a newer gateway",
      JSON.stringify({ ...wire, type: "channel.invited", extra: [1] }),
    ],
    [
      "optional fields that are not what they should be",
      JSON.stringify({
        ...wire,
        body: null,
        channel_id: 7,
        message_id: "42",
        sender_id: "",
      }),
    ],
    [
      "a Message id no gateway sends",
      JSON.stringify({ ...wire, message_id: 1.5 }),
    ],
    ["no title", JSON.stringify(untitled)],
    ["a user id that is not text", JSON.stringify({ ...wire, user_id: 7 })],
    ["a list", "[]"],
    ["null", "null"],
    ["not JSON", "{"],
    ["nothing", ""],
  ];
  return vectors.map(([name, kithwire]) => ({
    name,
    kithwire,
    expected: parseKithwirePush({ kithwire }) ?? null,
  }));
})();
const fixtures = {
  version: 1,
  connection: [
    "unauthorized",
    "disconnected",
    "connecting",
    "connected",
    "reconnecting",
  ].flatMap((state) =>
    CONNECTION_EVENTS.map((event) => ({
      state,
      event,
      expected: nextConnectionState(state as any, event),
    })),
  ),
  sending: ["pending", "sent", "failed"].flatMap((state) =>
    ["ack", "timeout", "retry"].map((event) => ({
      state,
      event,
      expected: nextMessageState(state as any, event as any),
    })),
  ),
  reducers: cases.map((c) => ({
    ...c,
    expected: project(messageReducer(c.initial, c.action)),
  })),
  clientFrames: frames,
  serverFrames: serverTypes.map(minimalServerFrame),
  normalization: [{ raw, expected: normalizeMessage(raw) }],
  types: [
    msg(),
    msg({ type: "system" }),
    msg({ type: "custom" }),
    msg({ type: "file" }),
    ...["image/png", "video/mp4", "application/pdf"].map((mimeType) =>
      msg({
        type: "file",
        attachments: [
          { id: 1, storageKey: "key", fileName: "file", mimeType, fileSize: 1 },
        ],
      }),
    ),
  ].map((message) => ({ message, expected: getMessageType(message) })),
  grouping: [
    msg(),
    msg({ senderId: "bob" }),
    msg({ type: "system" }),
    msg({ parentId: 1 }),
    msg({ isDeleted: true }),
    msg({ sendingStatus: "failed" }),
    msg({ sendingStatus: "pending" }),
    msg({ createdAt: "2026-09-19T00:04:59.000Z" }),
    msg({ createdAt: "2026-09-19T00:05:00.000Z" }),
    msg({ createdAt: "2026-09-19T00:01:00.000Z" }),
  ].map((current) => ({
    previous: base,
    current,
    expected: calcMessageGrouping(true, current, base, undefined),
  })),
  identityStorage,
  messageContent,
  messageSendBodies,
  channelListReducers,
  channelTitles,
  invalidChannelSummaries,
  pushes,
};
/** Writes each generated file, or with --check fails when one is stale. */
function emit(targets: string[], value: unknown, label: string) {
  const output = JSON.stringify(value, null, 2) + "\n";
  for (const target of targets) {
    if (process.argv.includes("--check")) {
      if (readFileSync(target, "utf8") !== output)
        throw new Error(`${label} is stale: ${target}`);
    } else writeFileSync(target, output);
  }
}

const IOS_TESTS = "packages/ios/Tests/KithwireChatTests/Resources";
const IOS_RESOURCES = "packages/ios/Sources/KithwireChat/Resources";
const ANDROID_TESTS = "packages/android/chat-core/src/test/resources";
const ANDROID_RESOURCES = "packages/android/chat-core/src/main/resources";

emit(
  [
    "packages/core/conformance/fixtures.json",
    `${IOS_TESTS}/fixtures.json`,
    `${ANDROID_TESTS}/fixtures.json`,
  ],
  fixtures,
  "Conformance fixtures",
);
emit(
  [
    `${IOS_RESOURCES}/frame-schemas.json`,
    `${ANDROID_RESOURCES}/frame-schemas.json`,
  ],
  frameSchemas,
  "Client frame schemas",
);
emit(
  [
    `${IOS_RESOURCES}/server-frame-schemas.json`,
    `${ANDROID_RESOURCES}/server-frame-schemas.json`,
  ],
  serverFrameSchemas(),
  "Server frame schemas",
);
const corpus = buildFuzzCorpus();
emit(
  [
    "packages/core/conformance/fuzz-corpus.json",
    `${IOS_TESTS}/fuzz-corpus.json`,
    `${ANDROID_TESTS}/fuzz-corpus.json`,
  ],
  corpus,
  "Server frame fuzz corpus",
);
console.log(
  `Verified ${cases.length} reducer vectors, ${frames.length} client frames, ${serverTypes.length} server frames and ${corpus.entries.length} corpus frames`,
);

emit(
  [`${IOS_RESOURCES}/policy.json`, `${ANDROID_RESOURCES}/policy.json`],
  {
    uploadExtensions: [...ALLOWED_EXTENSIONS],
    fileBytes: MAX_FILE_SIZE.document,
    videoBytes: MAX_FILE_SIZE.video,
    messageRateLimit: CONFIG_DEFAULTS.rateLimitMessagesPerUserPerMin,
    messageRateWindowMs: MESSAGE_RATE_WINDOW_MS,
    streamRateLimit: CONFIG_DEFAULTS.rateLimitStreamFramesPerUserPerSec,
    streamRateWindowMs: STREAM_RATE_WINDOW_MS,
    streamTextMax: STREAM_TEXT_MAX,
    streamReasoningMax: STREAM_REASONING_MAX,
  },
  "Native policy",
);
