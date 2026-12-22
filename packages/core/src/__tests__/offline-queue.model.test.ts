import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { MessageSendFrame } from "../protocol/frames";
import {
  OfflineQueue,
  type QueuedMessage,
  sendKey,
} from "../queue/offline-queue";
import { queueKeyPrefix, storageScope } from "../storage/kithwire-keys";
import { fuzzParameters, fuzzTimeout } from "../testing";
import { memoryStorage } from "./support/memory-storage";

const LIFETIME_MS = 20_000;
const SCOPES = ["alice", "bob"].map((userId) =>
  storageScope({ gatewayUrl: "http://gw", userId }),
);
/** Processes alive at once: two may be the same user's (two tabs). */
const PROCESSES = 3;

interface Entry extends QueuedMessage {
  order: number;
  /** The process that made the send. */
  owner: string;
}

/**
 * What a process holds: the sends it made, and those other processes of its
 * identity stored before it opened the identity.
 */
interface ModelProcess {
  owner: string;
  scope: string | undefined;
  held: Entry[];
  nextOrder: number;
}

/**
 * The storage is the only thing a restart keeps. Keys keep the order they
 * were first written in, as the storages the SDKs ship do.
 */
interface Model {
  now: number;
  stored: Map<string, Entry | string>;
  processes: ModelProcess[];
  launched: number;
}

interface Real {
  storage: ReturnType<typeof memoryStorage>["storage"];
  values: Map<string, string>;
  clock: { now: number };
  queues: OfflineQueue[];
  reported: unknown[];
}

const launch = (real: Real, owner: string) =>
  new OfflineQueue(real.storage, {
    now: () => real.clock.now,
    lifetimeMs: () => LIFETIME_MS,
    reportError: (error) => real.reported.push(error),
    owner,
  });

/** A new process in both worlds, under the same name. */
function start(model: Model, real: Real, index: number): ModelProcess {
  const owner = `process-${model.launched++}`;
  const process = { owner, scope: undefined, held: [], nextOrder: 0 };
  model.processes[index] = process;
  real.queues[index] = launch(real, owner);
  return process;
}

/** Twenty frames over three channels and five ids: an id recurs across channels. */
function frame(n: number): MessageSendFrame {
  return {
    type: "message.send",
    ref: `ref-${n}`,
    channel_id: `aaaaaaaa-0000-4000-8000-00000000000${n % 3}`,
    msg_type: (["text", "custom"] as const)[n % 2]!,
    content: `message ${n}`,
    client_msg_id: `cccccccc-0000-4000-8000-00000000000${n % 5}`,
  };
}

const idOf = (entry: Entry) => sendKey(entry.frame);
const keyOf = (scope: string, entry: Entry) =>
  queueKeyPrefix(scope) + idOf(entry);
const inOrder = (a: Entry, b: Entry) =>
  a.addedAt - b.addedAt || a.order - b.order;
const published = ({ frame: sent, addedAt, expiresAt }: Entry) => ({
  frame: sent,
  addedAt,
  expiresAt,
});

/** Every process holds what the model says, and storage is what a restart would find. */
function check(model: Model, real: Real) {
  real.queues.forEach((queue, index) => {
    expect(queue.peek()).toEqual(model.processes[index]!.held.map(published));
  });
  expect([...real.values].map(([key, raw]) => [key, raw] as const)).toEqual(
    [...model.stored].map(([key, value]) => [
      key,
      typeof value === "string" ? value : JSON.stringify(value),
    ]),
  );
}

type Command = fc.Command<Model, Real>;
const command = (
  name: string,
  run: (model: Model, real: Real) => void,
): Command => ({
  check: () => true,
  run(model, real) {
    run(model, real);
    check(model, real);
  },
  toString: () => name,
});

const forget = (model: Model, process: ModelProcess, entry: Entry) => {
  if (process.scope !== undefined)
    model.stored.delete(keyOf(process.scope, entry));
};

/** What `scope`'s next process finds, oldest first; expired strangers and junk go. */
function restore(model: Model, scope: string): Entry[] {
  const prefix = queueKeyPrefix(scope);
  const restored: Entry[] = [];
  for (const [key, value] of [...model.stored]) {
    const own = key.startsWith(prefix);
    if (typeof value === "string") {
      if (own) model.stored.delete(key);
    } else if (!own) {
      if (value.expiresAt <= model.now) model.stored.delete(key);
    } else if (key === prefix + idOf(value)) restored.push(value);
    else model.stored.delete(key);
  }
  return restored.sort(inOrder);
}

/**
 * The process takes in what is stored for `scope` and it does not hold. What
 * it held for another identity is forgotten; what it held for nobody yet is
 * stored now, after what was there.
 */
function open(model: Model, process: ModelProcess, scope: string) {
  if (process.scope !== undefined && process.scope !== scope) process.held = [];
  const unsaved = process.scope === undefined || process.scope !== scope;
  const held = process.held;
  const restored = restore(model, scope).filter(
    (entry) => !held.some((other) => idOf(other) === idOf(entry)),
  );
  process.scope = scope;
  process.nextOrder = Math.max(
    process.nextOrder,
    ...restored.map((entry) => entry.order + 1),
  );
  if (!unsaved) {
    process.held = [...held, ...restored].sort(inOrder);
    return;
  }
  const saved = held.map((entry) => ({ ...entry, order: process.nextOrder++ }));
  process.held = [...restored, ...saved];
  for (const entry of saved) model.stored.set(keyOf(scope, entry), entry);
}

const processIndex = fc.nat(PROCESSES - 1);
const scopeOf = fc.constantFrom(...SCOPES);

const enqueue = fc.tuple(processIndex, fc.nat(19)).map(([index, n]) =>
  command(`enqueue(process ${index}, ${n})`, (model, real) => {
    const process = model.processes[index]!;
    const entry: Entry = {
      frame: frame(n),
      addedAt: model.now,
      expiresAt: model.now + LIFETIME_MS,
      order: process.nextOrder++,
      owner: process.owner,
    };
    process.held = [
      ...process.held.filter((other) => idOf(other) !== idOf(entry)),
      entry,
    ];
    if (process.scope !== undefined)
      model.stored.set(keyOf(process.scope, entry), entry);
    real.queues[index]!.enqueue(frame(n));
  }),
);
/** The socket takes `accepted` frames and nothing is acknowledged yet. */
const flush = fc.tuple(processIndex, fc.nat(4)).map(([index, accepted]) =>
  command(`flush(process ${index}, accepting ${accepted})`, (model, real) => {
    const sent: unknown[] = [];
    let budget = accepted;
    real.queues[index]!.flush({
      send: (sending) => {
        if (budget-- <= 0) return false;
        sent.push(sending);
        return true;
      },
    });
    expect(sent).toEqual(
      model.processes[index]!.held.slice(0, accepted).map(
        (entry) => entry.frame,
      ),
    );
  }),
);
/** The gateway answers one send: acknowledged, or refused for good. */
const settle = fc.tuple(processIndex, fc.nat(9)).map(([index, pick]) =>
  command(`settle(process ${index}, ${pick})`, (model, real) => {
    const process = model.processes[index]!;
    const entry = process.held[pick % Math.max(process.held.length, 1)];
    if (!entry) return;
    process.held = process.held.filter((other) => other !== entry);
    forget(model, process, entry);
    real.queues[index]!.remove(entry.frame);
  }),
);
const tick = fc.integer({ min: 0, max: 8_000 }).map((ms) =>
  command(`tick(${ms})`, (model, real) => {
    model.now += ms;
    real.clock.now += ms;
  }),
);
const expire = processIndex.map((index) =>
  command(`takeExpired(process ${index})`, (model, real) => {
    const process = model.processes[index]!;
    const expired = process.held.filter(
      (entry) => entry.expiresAt <= model.now,
    );
    process.held = process.held.filter((entry) => !expired.includes(entry));
    for (const entry of expired) forget(model, process, entry);
    expect(real.queues[index]!.takeExpired()).toEqual(
      expired.map((entry) => entry.frame),
    );
  }),
);
/**
 * The session ends (disconnect, another user, a refusal): the process gives
 * up what it holds, but only its own sends leave the storage, and only while
 * the stored entry is still the one it wrote.
 */
const abandon = processIndex.map((index) =>
  command(`abandon(process ${index})`, (model, real) => {
    const process = model.processes[index]!;
    for (const entry of process.held) {
      if (entry.owner !== process.owner || process.scope === undefined)
        continue;
      const stored = model.stored.get(keyOf(process.scope, entry));
      if (typeof stored === "object" && stored.owner === process.owner)
        forget(model, process, entry);
    }
    process.held = [];
    real.queues[index]!.abandon();
  }),
);
/** The identity ends for this process: it forgets its sends and whose they were. */
const close = processIndex.map((index) =>
  command(`close(process ${index})`, (model, real) => {
    const process = model.processes[index]!;
    process.held = [];
    process.scope = undefined;
    real.queues[index]!.close();
  }),
);
/** `connect(user)`: the queue learns whose sends it holds. */
const signIn = fc.tuple(processIndex, scopeOf).map(([index, scope]) =>
  command(`open(process ${index}, ${scope})`, (model, real) => {
    open(model, model.processes[index]!, scope);
    real.queues[index]!.open(scope);
  }),
);
/** The process dies, wherever its sends were, and its user launches it again. */
const restart = fc.tuple(processIndex, scopeOf).map(([index, scope]) =>
  command(`restart(process ${index}, as ${scope})`, (model, real) => {
    open(model, start(model, real, index), scope);
    real.queues[index]!.open(scope);
  }),
);
/** The process dies and starts again before anyone has signed in. */
const relaunch = processIndex.map((index) =>
  command(`relaunch(process ${index})`, (model, real) => {
    start(model, real, index);
  }),
);
const junk = fc.oneof(
  fc.string(),
  fc.jsonValue({ maxDepth: 2 }).map((value) => JSON.stringify(value)),
  fc.constant(
    JSON.stringify({
      frame: { ...frame(0), msg_type: "system" },
      addedAt: 1,
      expiresAt: 2,
      order: 0,
      owner: "another writer",
    }),
  ),
  // What 97b926b stored: an entry nobody owns.
  fc.constant(
    JSON.stringify({ frame: frame(0), addedAt: 1, expiresAt: 2, order: 0 }),
  ),
);
/** Another writer (an older app version, a crash mid-write) left this behind. */
const garbage = fc.tuple(scopeOf, fc.nat(2), junk).map(([scope, n, raw]) =>
  command(`garbage(${scope}, ${n}, ${JSON.stringify(raw)})`, (model, real) => {
    const key = `${queueKeyPrefix(scope)}junk-${n}`;
    model.stored.set(key, raw);
    real.storage.setItem(key, raw);
  }),
);

describe("OfflineQueue model", () => {
  it(
    "keeps every unsettled send of every identity through flushes, restarts, other clients' ended sessions and other identities' work",
    () => {
      fc.assert(
        fc.property(
          fc.commands(
            [
              enqueue,
              flush,
              settle,
              tick,
              expire,
              abandon,
              close,
              signIn,
              restart,
              relaunch,
              garbage,
            ],
            { maxCommands: 40 },
          ),
          (commands) => {
            const { storage, values } = memoryStorage();
            const real: Real = {
              storage,
              values,
              clock: { now: 1_000_000 },
              queues: [],
              reported: [],
            };
            const model: Model = {
              now: 1_000_000,
              stored: new Map(),
              processes: [],
              launched: 0,
            };
            for (let index = 0; index < PROCESSES; index += 1)
              start(model, real, index);
            fc.modelRun(() => ({ model, real }), commands);
          },
        ),
        fuzzParameters(2000),
      );
    },
    fuzzTimeout() ?? 30_000,
  );

  // The defect this model was extended for: the queue used to drop a send
  // when the socket took it, so a restart before the acknowledgement lost it.
  it("restores a send whose process died between the socket write and the acknowledgement", () => {
    const { storage } = memoryStorage();
    const real = {
      storage,
      clock: { now: 0 },
      reported: [] as unknown[],
    } as Real;
    const scope = SCOPES[0]!;
    const first = launch(real, "first run");
    first.open(scope);
    first.enqueue(frame(1));
    first.flush({ send: () => true });

    const second = launch(real, "second run");
    second.open(scope);
    const sent: unknown[] = [];
    second.flush({ send: (sending) => sent.push(sending) > 0 });
    expect(sent).toEqual([frame(1)]);
  });

  // The defect ownership was added for: ending one client's session removed
  // every stored send of its identity, also the one another tab still held.
  it("keeps the send another client stored when this one's session ends", () => {
    const { storage } = memoryStorage();
    const real = {
      storage,
      clock: { now: 0 },
      reported: [] as unknown[],
    } as Real;
    const scope = SCOPES[0]!;
    const other = launch(real, "tab b");
    other.open(scope);
    other.enqueue(frame(1));
    const ending = launch(real, "tab a");
    ending.open(scope);
    ending.enqueue(frame(2));
    ending.abandon();
    ending.close();

    const next = launch(real, "tab b, launched again");
    next.open(scope);
    expect(next.peek().map((item) => item.frame)).toEqual([frame(1)]);
  });

  // Both tabs queued the same send; the stored entry is the later writer's.
  it("keeps the entry another client wrote over this one's own", () => {
    const { storage, values } = memoryStorage();
    const real = {
      storage,
      clock: { now: 0 },
      reported: [] as unknown[],
    } as Real;
    const scope = SCOPES[0]!;
    const first = launch(real, "tab a");
    first.open(scope);
    first.enqueue(frame(1));
    const second = launch(real, "tab b");
    second.open(scope);
    second.enqueue(frame(1));
    first.abandon();
    expect(values.size).toBe(1);
  });
});
