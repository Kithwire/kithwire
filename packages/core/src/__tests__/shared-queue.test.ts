import { describe, expect, it } from "vitest";
import type { Message } from "../types/message";
import { deferred, flush } from "../testing";
import {
  ack,
  channelId,
  connectAs,
  launch,
  queueOffline,
  refuse,
  relaunch,
  send,
  sent,
} from "./support/client-run";
import { memoryStorage } from "./support/memory-storage";

const otherChannel = "22222222-2222-4222-8222-222222222222";
const queueKeys = (values: Map<string, string>) =>
  [...values.keys()].filter((key) => key.startsWith("kithwire_queue_"));

describe("two tabs of one user sharing a storage", () => {
  async function tabs() {
    const { storage, values } = memoryStorage();
    const a = launch(storage);
    const b = launch(storage);
    return { storage, values, a, b };
  }

  it("keeps the other tab's queued send when this tab is handed another user", async () => {
    const { storage, a, b } = await tabs();
    await connectAs(a, "alice");
    await connectAs(b, "alice");
    queueOffline(b, "from tab b");
    await connectAs(a, "bob");
    expect(sent(await relaunch(storage))).toEqual(["from tab b"]);
  });

  it("keeps the other tab's send it had picked up itself when it is handed another user", async () => {
    const { storage, a, b } = await tabs();
    await connectAs(b, "alice");
    queueOffline(b, "from tab b");
    await connectAs(a, "alice");
    expect(sent(a)).toEqual(["from tab b"]);
    await connectAs(a, "bob");
    expect(sent(await relaunch(storage))).toEqual(["from tab b"]);
  });

  it("keeps the other tab's queued send when this tab disconnects or is refused", async () => {
    const { storage, a, b } = await tabs();
    await connectAs(b, "alice");
    queueOffline(b, "from tab b");
    await connectAs(a, "alice");
    await a.client.disconnect();
    await connectAs(a, "alice");
    a.transport.change("unauthorized");
    expect(sent(await relaunch(storage))).toEqual(["from tab b"]);
  });

  it("removes this tab's own unanswered sends when it is handed another user", async () => {
    const { storage, values, a, b } = await tabs();
    await connectAs(a, "alice");
    await connectAs(b, "alice");
    queueOffline(a, "from tab a");
    queueOffline(b, "from tab b");
    await connectAs(a, "bob");
    expect(queueKeys(values)).toHaveLength(1);
    expect(sent(await relaunch(storage))).toEqual(["from tab b"]);
  });

  it("settles for both tabs a send the gateway answered to the one that picked it up", async () => {
    const { storage, values, a, b } = await tabs();
    await connectAs(b, "alice");
    queueOffline(b, "from tab b");
    await connectAs(a, "alice");
    ack(a, a.transport.sent("message.send")[0]!);
    expect(queueKeys(values)).toEqual([]);
    expect(sent(await relaunch(storage))).toEqual([]);
  });
});

describe("a storage that fails", () => {
  function failingStorage() {
    const { storage, values } = memoryStorage();
    const failing = { setItem: false, removeItem: false, getAllKeys: false };
    const refuseWhen = (broken: boolean, operation: string) => {
      if (broken) throw new Error(`storage ${operation} failed`);
    };
    return {
      values,
      failing,
      storage: {
        getItem: storage.getItem,
        setItem: (key: string, value: string) => {
          refuseWhen(failing.setItem, "setItem");
          storage.setItem(key, value);
        },
        removeItem: (key: string) => {
          refuseWhen(failing.removeItem, "removeItem");
          storage.removeItem(key);
        },
        getAllKeys: () => {
          refuseWhen(failing.getAllKeys, "getAllKeys");
          return storage.getAllKeys();
        },
      },
    };
  }
  const reconnect = (run: ReturnType<typeof launch>) => {
    run.transport.change("reconnecting");
    run.transport.change("connected");
  };

  it("sends a message it could not store, and reports the storage failure", async () => {
    const { storage, values, failing } = failingStorage();
    const failures: unknown[] = [];
    const run = launch(
      storage,
      "http://gw",
      {},
      {
        reportError: (error) => failures.push(error),
      },
    );
    await connectAs(run, "alice");
    failing.setItem = true;

    const pending = run.client.sendMessage(channelId, { content: "unstored" });
    expect(sent(run)).toEqual(["unstored"]);
    expect(failures).toHaveLength(1);
    expect(queueKeys(values)).toEqual([]);

    // Unanswered, it is replayed like any other send; answered, never again.
    reconnect(run);
    expect(sent(run)).toEqual(["unstored", "unstored"]);
    ack(run, run.transport.sent("message.send")[0]!);
    await expect(pending.promise).resolves.toMatchObject({ id: 41 });
    reconnect(run);
    expect(sent(run)).toEqual(["unstored", "unstored"]);
  });

  it("settles a send whose stored entry cannot be removed, reports it, and removes the entry once it can", async () => {
    const { storage, values, failing } = failingStorage();
    const failures: unknown[] = [];
    const run = launch(
      storage,
      "http://gw",
      {},
      {
        reportError: (error) => failures.push(error),
      },
    );
    await connectAs(run, "alice");
    const pending = run.client.sendMessage(channelId, { content: "kept" });
    failing.removeItem = true;
    ack(run, run.transport.sent("message.send")[0]!);

    await expect(pending.promise).resolves.toMatchObject({ id: 41 });
    expect(failures).toHaveLength(1);
    expect(queueKeys(values)).toHaveLength(1);
    reconnect(run);
    expect(sent(run)).toEqual(["kept"]);

    failing.removeItem = false;
    reconnect(run);
    expect(queueKeys(values)).toEqual([]);
    expect(sent(run)).toEqual(["kept"]);
  });

  it("lets the gateway's duplicate answer settle an entry the previous run could not remove", async () => {
    const { storage, values, failing } = failingStorage();
    const first = launch(storage, "http://gw", {}, { reportError: () => {} });
    await connectAs(first, "alice");
    const frame = send(first, "answered, still stored");
    failing.removeItem = true;
    ack(first, frame);

    failing.removeItem = false;
    const second = await relaunch(storage);
    expect(sent(second)).toEqual(["answered, still stored"]);
    refuse(second, second.transport.sent("message.send")[0]!, 4090);
    expect(queueKeys(values)).toEqual([]);
    expect(second.reported).toEqual([]);
  });

  it("connects and sends when it cannot even be listed", async () => {
    const { storage, failing } = failingStorage();
    const failures: unknown[] = [];
    const run = launch(
      storage,
      "http://gw",
      {},
      {
        reportError: (error) => failures.push(error),
      },
    );
    failing.getAllKeys = true;
    await connectAs(run, "alice");
    expect(failures.length).toBeGreaterThan(0);
    const frame = send(run, "sent anyway");
    ack(run, frame);
    expect(sent(run)).toEqual(["sent anyway"]);
  });
});

describe("one client_msg_id used in two channels", () => {
  it("is two sends, each stored, replayed and settled on its own", async () => {
    const { storage, values } = memoryStorage();
    const run = launch(storage);
    await connectAs(run, "alice");
    run.transport.change("reconnecting");
    const one = run.client.sendMessage(channelId, {
      content: "to one",
      clientMsgId: "cccccccc-0000-4000-8000-0000000000aa",
    });
    const two = run.client.sendMessage(otherChannel, {
      content: "to two",
      clientMsgId: "cccccccc-0000-4000-8000-0000000000aa",
    });
    one.promise.catch(() => {});
    expect(two.localMessage.channelId).toBe(otherChannel);
    expect(queueKeys(values)).toHaveLength(2);

    run.transport.change("connected");
    expect(sent(run)).toEqual(["to one", "to two"]);
    const settled: Message[] = [];
    void two.promise.then((message) => settled.push(message));
    ack(run, run.transport.sent("message.send")[1]!);
    await flush();
    expect(settled).toMatchObject([{ channelId: otherChannel, id: 41 }]);
    expect(queueKeys(values)).toHaveLength(1);

    expect(sent(await relaunch(storage))).toEqual(["to one"]);
  });
});

describe("a send made while the first token is still on its way", () => {
  it("is stored at once and survives the process", async () => {
    const { storage, values } = memoryStorage();
    const token = deferred<string>();
    const run = launch(
      storage,
      "http://gw",
      {},
      {
        provider: () => token.promise,
      },
    );
    run.client.connect("alice").catch(() => {});
    await flush();
    run.client
      .sendMessage(channelId, { content: "before the token" })
      .promise.catch(() => {});
    expect(queueKeys(values)).toHaveLength(1);

    expect(sent(await relaunch(storage))).toEqual(["before the token"]);
  });

  it("is stored once the user is known when it was made before connect()", async () => {
    const { storage, values } = memoryStorage();
    const token = deferred<string>();
    const run = launch(
      storage,
      "http://gw",
      {},
      {
        provider: () => token.promise,
      },
    );
    run.client
      .sendMessage(channelId, { content: "before connect" })
      .promise.catch(() => {});
    expect(queueKeys(values)).toEqual([]);
    run.client.connect("alice").catch(() => {});
    expect(queueKeys(values)).toHaveLength(1);
  });
});

describe("a reconnect", () => {
  it("replays the queued sends before anything a connection listener sends, each once", async () => {
    const { storage } = memoryStorage();
    const run = launch(storage);
    await connectAs(run, "alice");
    queueOffline(run, "queued");
    run.client.onConnectionStateChange((state) => {
      if (state === "connected")
        run.client
          .sendMessage(channelId, { content: "from the listener" })
          .promise.catch(() => {});
    });
    run.transport.change("connected");
    expect(sent(run)).toEqual(["queued", "from the listener"]);
  });
});
