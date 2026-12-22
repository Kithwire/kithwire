import { beforeEach, describe, expect, it } from "vitest";
import type { MessageSendFrame } from "../protocol/frames";
import { OfflineQueue, sendKey } from "../queue/offline-queue";
import { queueKeyPrefix, storageScope } from "../storage/kithwire-keys";
import type { CacheStorage } from "../storage/types";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const testFrame: MessageSendFrame = {
  type: "message.send",
  ref: "ref-1",
  channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
  msg_type: "text",
  content: "hello",
  client_msg_id: "cccccccc-0000-4000-8000-000000000001",
};
const frame2: MessageSendFrame = {
  ...testFrame,
  ref: "ref-2",
  client_msg_id: "cccccccc-0000-4000-8000-000000000002",
};
const LIFETIME_MS = 60_000;
const alice = storageScope({ gatewayUrl: "http://gw", userId: "alice" });
const bob = storageScope({ gatewayUrl: "http://gw", userId: "bob" });
const otherChannel: MessageSendFrame = {
  ...testFrame,
  ref: "ref-4",
  channel_id: "aaaaaaaa-0000-4000-8000-000000000002",
  content: "hello there",
};
const keyOf = (scope: string, frame: MessageSendFrame) =>
  queueKeyPrefix(scope) + sendKey(frame);

function connectedTransport() {
  const transport = new StubTransport();
  transport.change("connected");
  return transport;
}

describe("OfflineQueue", () => {
  let storage: CacheStorage;
  let values: Map<string, string>;
  let reported: unknown[];
  let discarded: string[];
  let clock: { now: number };
  /** A queue as a new process or another tab would build it; `scope` names whose it is. */
  const queueOf = (scope?: string) => {
    const queue = new OfflineQueue(storage, {
      now: () => clock.now,
      lifetimeMs: () => LIFETIME_MS,
      reportError: (error) => reported.push(error),
      reportDiscarded: (error) => discarded.push(error.message),
    });
    if (scope !== undefined) queue.open(scope);
    return queue;
  };
  const frames = (queue: OfflineQueue) =>
    queue.peek().map((item) => item.frame);

  beforeEach(() => {
    ({ storage, values } = memoryStorage());
    reported = [];
    discarded = [];
    clock = { now: 1000 };
  });

  it("stores each send of an identity and restores them in order", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    queue.enqueue(frame2);

    expect(queue.peek()).toEqual([
      { frame: testFrame, addedAt: 1000, expiresAt: 1000 + LIFETIME_MS },
      { frame: frame2, addedAt: 1000, expiresAt: 1000 + LIFETIME_MS },
    ]);
    expect(frames(queueOf(alice))).toEqual([testFrame, frame2]);
  });

  it("keeps sends in memory until it knows whose they are", () => {
    const queue = queueOf();
    queue.enqueue(testFrame);
    expect(values.size).toBe(0);

    queue.open(alice);
    expect(frames(queueOf(alice))).toEqual([testFrame]);
  });

  it("puts the sends an earlier run left before those made since", () => {
    queueOf(alice).enqueue(testFrame);
    const queue = queueOf();
    queue.enqueue(frame2);
    queue.open(alice);

    expect(frames(queue)).toEqual([testFrame, frame2]);
    expect(frames(queueOf(alice))).toEqual([testFrame, frame2]);
  });

  it("sends every frame in order and keeps each until it is settled", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    queue.enqueue(frame2);
    const transport = connectedTransport();
    queue.flush(transport);

    expect(transport.frames).toEqual([testFrame, frame2]);
    expect(frames(queueOf(alice))).toEqual([testFrame, frame2]);

    queue.remove(testFrame);
    expect(frames(queue)).toEqual([frame2]);
    expect(frames(queueOf(alice))).toEqual([frame2]);
  });

  it("holds one client_msg_id used in two channels as two sends", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    queue.enqueue(otherChannel);
    expect(frames(queueOf(alice))).toEqual([testFrame, otherChannel]);

    queue.remove(otherChannel);
    expect(frames(queue)).toEqual([testFrame]);
    expect(frames(queueOf(alice))).toEqual([testFrame]);
  });

  it("stops sending at the frame the transport refuses", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    queue.enqueue(frame2);
    const offered: unknown[] = [];
    queue.flush({
      send: (frame) => {
        offered.push(frame);
        return false;
      },
    });

    expect(offered).toEqual([testFrame]);
    expect(frames(queue)).toEqual([testFrame, frame2]);
  });

  it("replaces a send queued again for the same channel and client_msg_id", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    queue.enqueue(frame2);
    const again = { ...testFrame, ref: "ref-3" };
    queue.enqueue(again);

    expect(frames(queue)).toEqual([frame2, again]);
    expect(frames(queueOf(alice))).toEqual([frame2, again]);
  });

  it("finds the send an answer's ref belongs to", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    expect(queue.sendOf("ref-1")).toEqual(testFrame);
    expect(queue.sendOf("ref-9")).toBeUndefined();
  });

  it("hands back the frames whose lifetime has passed", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    clock.now += LIFETIME_MS - 1;
    queue.enqueue(frame2);
    expect(queue.takeExpired()).toEqual([]);
    clock.now += 1;

    expect(queue.takeExpired()).toEqual([testFrame]);
    expect(frames(queue)).toEqual([frame2]);
    expect(frames(queueOf(alice))).toEqual([frame2]);
  });

  it("gives up the sends it made, in memory and in storage", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    queue.abandon();

    expect(queue.size()).toBe(0);
    expect(values.size).toBe(0);
  });

  it("gives up only its hold on the sends another client of the identity stored", () => {
    queueOf(alice).enqueue(testFrame);
    const queue = queueOf(alice);
    queue.enqueue(frame2);
    expect(frames(queue)).toEqual([testFrame, frame2]);
    queue.abandon();

    expect(queue.size()).toBe(0);
    expect(frames(queueOf(alice))).toEqual([testFrame]);
  });

  it("takes in what another client stored since, when its identity is opened again", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    clock.now += 1;
    queueOf(alice).enqueue(frame2);
    queue.open(alice);
    expect(frames(queue)).toEqual([testFrame, frame2]);

    queue.abandon();
    queue.open(alice);
    expect(frames(queue)).toEqual([frame2]);
  });

  it("settles a send for every client, whoever stored it", () => {
    const other = queueOf(alice);
    other.enqueue(testFrame);
    queueOf(alice).remove(testFrame);

    expect(values.size).toBe(0);
    other.abandon();
    expect(frames(queueOf(alice))).toEqual([]);
  });

  it("forgets its sends without touching storage when closed", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    queue.close();
    queue.enqueue(frame2);

    expect(frames(queue)).toEqual([frame2]);
    expect(frames(queueOf(alice))).toEqual([testFrame]);
  });

  it("never carries one identity's sends over to the next it is opened for", () => {
    const queue = queueOf(alice);
    queue.enqueue(testFrame);
    queue.open(bob);

    expect(frames(queue)).toEqual([]);
    expect(frames(queueOf(bob))).toEqual([]);
    expect(frames(queueOf(alice))).toEqual([testFrame]);
  });

  it("leaves another identity's sends alone whatever it does with its own", () => {
    queueOf(alice).enqueue(testFrame);
    const queue = queueOf(bob);
    queue.enqueue(frame2);
    queue.flush(connectedTransport());
    queue.remove(frame2);
    queue.enqueue(testFrame);
    queue.abandon();

    expect(frames(queueOf(alice))).toEqual([testFrame]);
  });

  it("removes the expired sends another identity left behind", () => {
    queueOf(alice).enqueue(testFrame);
    clock.now += LIFETIME_MS;
    queueOf(alice).enqueue(frame2);
    queueOf(bob);

    expect([...values.keys()]).toEqual([keyOf(alice, frame2)]);
  });

  it("reports and discards its entries that are not queued message sends", () => {
    const prefix = queueKeyPrefix(alice);
    const stored = { addedAt: 1, expiresAt: 9e15, order: 0, owner: "a run" };
    const entry = (frame: unknown, key: string, fields: object = stored) =>
      values.set(prefix + key, JSON.stringify({ frame, ...fields }));
    entry(testFrame, sendKey(testFrame));
    entry({ ...testFrame, msg_type: "system" }, "system");
    entry(
      {
        type: "typing.start",
        channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
      },
      "typing",
    );
    entry(frame2, "stored under another id");
    entry(frame2, sendKey(frame2), { ...stored, owner: undefined });
    values.set(`${prefix}not-json`, "{");
    values.set(`${prefix}no-order`, JSON.stringify({ frame: testFrame }));

    const queue = queueOf(alice);
    expect(frames(queue)).toEqual([testFrame]);
    expect(discarded).toEqual(["Discarded 6 unreadable offline queue entries"]);
    expect(reported).toEqual([]);
    expect([...values.keys()]).toEqual([keyOf(alice, testFrame)]);
  });

  it("discards stored sends the gateway's limits refuse and replays the rest, reporting once", () => {
    const prefix = queueKeyPrefix(alice);
    const stored = { addedAt: 1, expiresAt: 9e15, order: 0, owner: "a run" };
    const put = (frame: MessageSendFrame, fields: object = stored) =>
      values.set(prefix + sendKey(frame), JSON.stringify({ frame, ...fields }));
    const tooLong = { ...frame2, content: "x".repeat(5001) };
    const unboundedOrder = {
      ...testFrame,
      ref: "ref-5",
      client_msg_id: "cccccccc-0000-4000-8000-000000000005",
    };
    const unboundedRef = { ...otherChannel, ref: "r".repeat(129) };
    put(tooLong);
    put(unboundedOrder, { ...stored, order: 1e300 });
    put(unboundedRef);
    put(testFrame, { ...stored, order: 1 });

    const queue = queueOf(alice);
    expect(frames(queue)).toEqual([testFrame]);
    expect(discarded).toEqual(["Discarded 3 unreadable offline queue entries"]);
    expect(reported).toEqual([]);
  });

  it("discards stored sends whose metadata or frame the gateway refuses before a valid one", () => {
    const prefix = queueKeyPrefix(alice);
    const stored = { addedAt: 1, expiresAt: 9e15, order: 0, owner: "a run" };
    const put = (frame: MessageSendFrame, order: number) =>
      values.set(
        prefix + sendKey(frame),
        JSON.stringify({ frame, ...stored, order }),
      );
    const variant = (n: number, fields: Partial<MessageSendFrame>) => ({
      ...testFrame,
      ref: `ref-${n}`,
      client_msg_id: `cccccccc-0000-4000-8000-0000000000${n}`,
      ...fields,
    });
    let nested: Record<string, unknown> = {};
    for (let level = 0; level < 32; level += 1) nested = { next: nested };
    // Over the 10 KiB metadata cap, and the frame over the socket's 64 KiB.
    put(variant(10, { metadata: { blob: "x".repeat(70_000) } }), 0);
    put(variant(11, { metadata: { _actions: [] } }), 1);
    put(variant(12, { metadata: nested }), 2);
    put(variant(13, { custom_type: "c".repeat(66_000) }), 3);
    put(testFrame, 4);

    const queue = queueOf(alice);
    expect(frames(queue)).toEqual([testFrame]);
    expect(discarded).toEqual(["Discarded 4 unreadable offline queue entries"]);
    expect([...values.keys()]).toEqual([keyOf(alice, testFrame)]);
  });

  it("removes the entry of a send it gives up even when no queue would restore it", () => {
    const queue = queueOf(alice);
    queue.enqueue({ ...testFrame, content: "x".repeat(5001) });
    queue.abandon();
    expect([...values.keys()]).toEqual([]);
  });

  it("numbers sends again before their order would leave the safe-integer range", () => {
    const prefix = queueKeyPrefix(alice);
    // Another run's entry keeps its order: it is that run's to write.
    values.set(
      prefix + sendKey(testFrame),
      JSON.stringify({
        frame: testFrame,
        addedAt: 999,
        expiresAt: 9e15,
        order: Number.MAX_SAFE_INTEGER,
        owner: "a run",
      }),
    );
    queueOf(alice).enqueue(frame2);

    expect(frames(queueOf(alice))).toEqual([testFrame, frame2]);
    expect(discarded).toEqual([]);
    const orders = [...values.values()].map(
      (raw) => (JSON.parse(raw) as { order: number }).order,
    );
    expect(orders.every(Number.isSafeInteger)).toBe(true);
  });

  it("never stores an order outside the safe-integer range, even while opening", () => {
    values.set(
      queueKeyPrefix(alice) + sendKey(testFrame),
      JSON.stringify({
        frame: testFrame,
        addedAt: 1000,
        expiresAt: 9e15,
        order: Number.MAX_SAFE_INTEGER,
        owner: "a run",
      }),
    );
    const written: number[] = [];
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
      written.push((JSON.parse(value) as { order: number }).order);
      setItem(key, value);
    };
    const queue = queueOf();
    queue.enqueue(frame2);
    queue.open(alice);

    expect(frames(queue)).toEqual([testFrame, frame2]);
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((order) => !Number.isSafeInteger(order))).toEqual([]);
  });

  it("queues and stores a send as JSON carries it", () => {
    const queue = queueOf(alice);
    const frame = {
      ...testFrame,
      metadata: { at: new Date(0), gone: undefined },
    } as MessageSendFrame;
    expect(queue.enqueue(frame)).toBe(true);
    const snapshot = {
      ...testFrame,
      metadata: { at: "1970-01-01T00:00:00.000Z" },
    };
    expect(frames(queue)).toEqual([snapshot]);
    expect(frames(queue)[0]).not.toBe(frame);
    expect(JSON.parse(values.get(keyOf(alice, testFrame))!).frame).toEqual(
      snapshot,
    );
  });

  it("refuses to queue a send no run could send", () => {
    const queue = queueOf(alice);
    expect(queue.enqueue({ ...testFrame, content: "" })).toBe(false);
    expect(queue.size()).toBe(0);
    expect([...values.keys()]).toEqual([]);
  });

  it("never writes back over the send another client stored since, even when numbering again", () => {
    const first = new OfflineQueue(storage, {
      now: () => clock.now,
      lifetimeMs: () => LIFETIME_MS,
      owner: "first",
    });
    const second = new OfflineQueue(storage, {
      now: () => clock.now,
      lifetimeMs: () => LIFETIME_MS,
      owner: "second",
    });
    first.open(alice);
    first.enqueue({ ...testFrame, content: "first" });
    second.open(alice);
    second.enqueue({ ...testFrame, content: "second" });
    second.enqueue(frame2);
    const key2 = keyOf(alice, frame2);
    values.set(
      key2,
      JSON.stringify({
        ...JSON.parse(values.get(key2)!),
        order: Number.MAX_SAFE_INTEGER,
      }),
    );
    const stored = () =>
      JSON.parse(values.get(keyOf(alice, testFrame))!) as {
        owner: string;
        frame: MessageSendFrame;
      };

    first.open(alice);
    expect([stored().owner, stored().frame.content]).toEqual([
      "second",
      "second",
    ]);
    first.abandon();
    expect(values.has(keyOf(alice, testFrame))).toBe(true);
  });

  it("ignores what an earlier version stored under one shared key", () => {
    values.set(
      "kithwire_queue",
      JSON.stringify([{ frame: testFrame, addedAt: 1 }]),
    );
    expect(frames(queueOf(alice))).toEqual([]);
    expect(reported).toEqual([]);
  });
});

describe("OfflineQueue over a storage that fails", () => {
  function failing() {
    const { storage, values } = memoryStorage();
    const broken = { setItem: false, removeItem: false, read: false };
    const unless = (isBroken: boolean) => {
      if (isBroken) throw new Error("storage failed");
    };
    const reported: unknown[] = [];
    const flaky: CacheStorage = {
      getItem: (key) => {
        unless(broken.read);
        return storage.getItem(key);
      },
      setItem: (key, value) => {
        unless(broken.setItem);
        storage.setItem(key, value);
      },
      removeItem: (key) => {
        unless(broken.removeItem);
        storage.removeItem(key);
      },
      getAllKeys: () => {
        unless(broken.read);
        return storage.getAllKeys();
      },
    };
    const queueOf = () => {
      const queue = new OfflineQueue(flaky, {
        now: () => 1000,
        lifetimeMs: () => LIFETIME_MS,
        reportError: (error) => reported.push(error),
      });
      queue.open(alice);
      return queue;
    };
    return { values, broken, reported, queueOf };
  }
  const contents = (queue: OfflineQueue) =>
    queue.peek().map((item) => item.frame.content);

  it("keeps a send it could not store, in memory only, and reports the failure", () => {
    const f = failing();
    const queue = f.queueOf();
    f.broken.setItem = true;
    queue.enqueue(testFrame);

    expect(contents(queue)).toEqual(["hello"]);
    expect(f.reported).toHaveLength(1);
    expect(f.values.size).toBe(0);
    queue.remove(testFrame);
    expect(queue.size()).toBe(0);
    expect(f.reported).toHaveLength(1);
  });

  it("settles a send whose entry it cannot remove, reports once, and removes the entry when it can", () => {
    const f = failing();
    const queue = f.queueOf();
    queue.enqueue(testFrame);
    f.broken.removeItem = true;
    queue.remove(testFrame);
    const transport = connectedTransport();
    queue.flush(transport);
    queue.open(alice);

    expect(queue.size()).toBe(0);
    expect(transport.frames).toEqual([]);
    expect(f.reported).toHaveLength(1);
    expect(f.values.size).toBe(1);

    f.broken.removeItem = false;
    queue.flush(transport);
    expect(f.values.size).toBe(0);
    expect(f.reported).toHaveLength(1);
  });

  it("does not remove later the entry of a send queued again", () => {
    const f = failing();
    const queue = f.queueOf();
    queue.enqueue(testFrame);
    f.broken.removeItem = true;
    queue.remove(testFrame);
    f.broken.removeItem = false;
    queue.enqueue(testFrame);
    queue.flush(connectedTransport());

    expect(contents(f.queueOf())).toEqual(["hello"]);
  });

  it("gives up its sends even when their entries cannot be removed yet", () => {
    const f = failing();
    const queue = f.queueOf();
    queue.enqueue(testFrame);
    f.broken.removeItem = true;
    queue.abandon();
    expect(queue.size()).toBe(0);
    expect(f.reported).toHaveLength(1);

    f.broken.removeItem = false;
    queue.flush(connectedTransport());
    expect(f.values.size).toBe(0);
  });

  it("opens with what it holds when the storage cannot be read", () => {
    const f = failing();
    f.queueOf().enqueue(testFrame);
    f.broken.read = true;
    const queue = f.queueOf();
    queue.enqueue(frame2);

    expect(contents(queue)).toEqual(["hello"]);
    expect(f.reported).toHaveLength(1);
    f.broken.read = false;
    expect(f.queueOf().size()).toBe(2);
  });
});

describe("storageScope", () => {
  const scope = (gatewayUrl: string, userId: string, applicationId?: string) =>
    storageScope({ gatewayUrl, applicationId, userId });

  it("is the same for one user of one Application on one gateway", () => {
    expect(scope("http://gw/", "alice")).toBe(scope("http://gw", "alice"));
    expect(scope("http://gw", "alice", "app")).toBe(
      scope("http://gw", "alice", "app"),
    );
  });

  it("differs by gateway, Application and user, whatever characters they hold", () => {
    const scopes = [
      scope("http://gw", "alice"),
      scope("http://gw", "bob"),
      scope("http://other", "alice"),
      scope("http://gw", "alice", "app-a"),
      scope("http://gw", "alice", "app-b"),
      scope("http://gw", 'a","b'),
      scope('http://gw","a', "b"),
      scope("http://gw", "alice:"),
      scope("http://gw", "null", "alice"),
    ];
    expect(new Set(scopes).size).toBe(scopes.length);
    for (const one of scopes)
      for (const other of scopes)
        expect(
          one !== other &&
            queueKeyPrefix(one).startsWith(queueKeyPrefix(other)),
        ).toBe(false);
  });
});
