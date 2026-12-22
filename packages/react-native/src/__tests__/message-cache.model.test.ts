import { MemoryCacheAdapter, type Message } from "@kithwire/chat-core";
import {
  fuzzParameters,
  fuzzTimeout,
  makeMessage,
} from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MessageCache } from "../cache/message-cache";

const LIMITS = { maxMessagesPerChannel: 3, maxChannels: 2 };
const CHANNELS = ["a", "b", "c"] as const;
const keyFor = (channel: string) => `kithwire_messages_${channel}`;

/** What the cache should hold, and the storage's own key order (a Map's insertion order). */
interface Model {
  stored: Map<string, Message[] | "corrupt">;
  recency: string[];
  storageOrder: string[];
}
interface Real {
  storage: MemoryCacheAdapter;
  cache: MessageCache;
  corrupted: string[];
}

const open = (real: Real) =>
  new MessageCache(real.storage, LIMITS, (channel) =>
    real.corrupted.push(channel),
  );

function write(model: Model, channel: string, value: Message[] | "corrupt") {
  if (!model.stored.has(channel)) model.storageOrder.push(channel);
  model.stored.set(channel, value);
}
function forget(model: Model, channel: string) {
  model.stored.delete(channel);
  model.storageOrder = model.storageOrder.filter((id) => id !== channel);
  model.recency = model.recency.filter((id) => id !== channel);
}
function touch(model: Model, channel: string) {
  model.recency = [...model.recency.filter((id) => id !== channel), channel];
}
function modelSet(model: Model, channel: string, messages: Message[]) {
  write(model, channel, messages.slice(-LIMITS.maxMessagesPerChannel));
  touch(model, channel);
  while (model.recency.length > LIMITS.maxChannels) {
    const oldest = model.recency[0]!;
    forget(model, oldest);
  }
}
/** The cache's get: a readable entry is touched, a corrupt one forgotten. */
function modelGet(model: Model, channel: string): Message[] | "corrupt" {
  const value = model.stored.get(channel);
  if (value === undefined) return [];
  if (value === "corrupt") forget(model, channel);
  else touch(model, channel);
  return value;
}

function check(model: Model, real: Real) {
  const keys = real.storage
    .getAllKeys()
    .filter((key) => key.startsWith("kithwire_messages_"));
  expect(keys).toEqual(model.storageOrder.map(keyFor));
  for (const [channel, value] of model.stored)
    if (value !== "corrupt")
      expect(JSON.parse(real.storage.getItem(keyFor(channel))!)).toEqual(value);
}

const message = fc
  .tuple(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 5 }))
  .map(([id, client]) => makeMessage(id, { clientMsgId: `c${client}` }));
const channel = fc.constantFrom(...CHANNELS);

type Command = fc.Command<Model, Real>;
const command = (name: string, run: (m: Model, r: Real) => void): Command => ({
  check: () => true,
  run(model, real) {
    run(model, real);
    check(model, real);
  },
  toString: () => name,
});

const set = fc
  .tuple(channel, fc.array(message, { maxLength: 5 }))
  .map(([id, messages]) =>
    command(`set(${id}, ${messages.length})`, (model, real) => {
      modelSet(model, id, messages);
      real.cache.set(id, messages);
    }),
  );
const get = channel.map((id) =>
  command(`get(${id})`, (model, real) => {
    const expected = modelGet(model, id);
    const before = real.corrupted.length;
    const got = real.cache.get(id);
    if (expected === "corrupt") {
      expect(got).toEqual([]);
      expect(real.corrupted.slice(before)).toEqual([id]);
    } else expect(got).toEqual(expected);
  }),
);
const append = fc.tuple(channel, message).map(([id, added]) =>
  command(`append(${id}, ${added.id}/${added.clientMsgId})`, (model, real) => {
    const current = modelGet(model, id);
    const list = current === "corrupt" ? [] : current;
    const known = list.some(
      (m) =>
        m.clientMsgId === added.clientMsgId ||
        (m.id !== 0 && m.id === added.id),
    );
    if (!known) modelSet(model, id, [...list, added]);
    real.cache.append(id, added);
  }),
);
const clear = fc.constant(
  command("clear", (model, real) => {
    model.stored.clear();
    model.recency = [];
    model.storageOrder = [];
    real.cache.clear();
  }),
);
const reload = fc.constant(
  command("reload", (model, real) => {
    model.recency = [...model.storageOrder];
    real.cache = open(real);
  }),
);
/** Text another writer (an older app version, a crash mid-write) left behind. */
const damage = fc.oneof(
  fc.string().map((text) => `{${text}`),
  fc.constantFrom("null", "42", "{}", '"text"'),
  fc
    .jsonValue({ maxDepth: 2 })
    .map((junk) => JSON.stringify([makeMessage(1), junk ?? null, 1])),
  message.map((m) => JSON.stringify([{ ...m, type: "voice" }])),
);
const corrupt = fc.tuple(channel, damage).map(([id, raw]) =>
  command(`corrupt(${id}, ${JSON.stringify(raw)})`, (model, real) => {
    write(model, id, "corrupt");
    real.storage.setItem(keyFor(id), raw);
  }),
);

describe("MessageCache model", () => {
  it(
    "matches a bounded, least-recently-used model through reloads and corrupt entries",
    () => {
      fc.assert(
        fc.property(
          fc.commands([set, get, append, clear, reload, corrupt], {
            maxCommands: 30,
          }),
          (commands) => {
            const real: Real = {
              storage: new MemoryCacheAdapter(),
              cache: undefined as unknown as MessageCache,
              corrupted: [],
            };
            real.cache = open(real);
            fc.modelRun(
              () => ({
                model: { stored: new Map(), recency: [], storageOrder: [] },
                real,
              }),
              commands,
            );
          },
        ),
        fuzzParameters(200),
      );
    },
    fuzzTimeout(),
  );
});
