import { describe, expect, it } from "vitest";
import { KithwireNotFoundError } from "../errors";
import { answer, collect, createTestClient } from "./support/fake-gateway";
import {
  CHANNEL_ID,
  page,
  wireChannel,
  wireMessage,
  wireUser,
} from "./support/wire-fixtures";

const named = (id: string) => ({ ...wireUser, id });
const numbered = (id: number) => ({ ...wireMessage, id });

describe("list", () => {
  it("returns one page and the cursor of the next", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, page([named("a"), named("b")], "after-b")));

    const first = await kithwire.users.list({ limit: 2 });

    expect(first.items.map((user) => user.id)).toEqual(["a", "b"]);
    expect(first.nextCursor).toBe("after-b");
  });

  it("returns a null cursor on the last page", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, page([named("c")])));

    await expect(
      kithwire.users.list({ cursor: "after-b" }),
    ).resolves.toMatchObject({ nextCursor: null });
  });
});

describe("listAll", () => {
  it("walks every page in order, keeping the filters and the page size", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(
      answer(200, page([named("a"), named("b")], "after-b")),
      answer(200, page([named("c"), named("d")], "after-d")),
      answer(200, page([named("e")])),
    );

    const users = await collect(
      kithwire.users.listAll({ status: "active", limit: 2 }),
    );

    expect(users.map((user) => user.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(gateway.requests.map((request) => request.query)).toEqual([
      { status: "active", limit: "2" },
      { status: "active", limit: "2", cursor: "after-b" },
      { status: "active", limit: "2", cursor: "after-d" },
    ]);
  });

  it("fetches a page only when the walk reaches it", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(
      answer(200, page([wireChannel, wireChannel], "next")),
      answer(200, page([wireChannel])),
    );

    for await (const channel of kithwire.channels.listAll()) {
      expect(channel.id).toBe(CHANNEL_ID);
      break;
    }

    expect(gateway.requests).toHaveLength(1);
  });

  it("yields nothing for an empty list", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, page([])));

    await expect(collect(kithwire.apiKeys.listAll())).resolves.toEqual([]);
  });

  it("rejects the walk with the page's failure", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(
      answer(200, page([named("a")], "after-a")),
      answer(404, { error: "Application not found" }),
    );

    await expect(collect(kithwire.users.listAll())).rejects.toBeInstanceOf(
      KithwireNotFoundError,
    );
  });

  it.each([
    ["sessions", (kithwire) => kithwire.users.sessions.listAll("alice")],
    [
      "participants",
      (kithwire) => kithwire.channels.participants.listAll(CHANNEL_ID),
    ],
    [
      "audit events",
      (kithwire) => kithwire.auditEvents.listAll({ action: "x" }),
    ],
  ] as [
    string,
    (
      kithwire: ReturnType<typeof createTestClient>["kithwire"],
    ) => AsyncIterable<unknown>,
  ][])("follows the cursor through %s", async (_, walk) => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, page([], "next")), answer(200, page([])));

    await collect(walk(kithwire));

    expect(gateway.requests.map((request) => request.query["cursor"])).toEqual([
      undefined,
      "next",
    ]);
  });
});

const history = (ids: number[], more: boolean) =>
  answer(200, { messages: ids.map(numbered), has_more: more });

// The gateway answers every page oldest first. The SDK answers in the
// direction the page was read, so the last item is where the next page starts.
describe("channels.messages.list", () => {
  it("answers the newest Messages, newest first", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(history([4, 5, 6], true));

    const newest = await kithwire.channels.messages.list(CHANNEL_ID, {
      limit: 3,
    });

    expect(newest.items.map((message) => message.id)).toEqual([6, 5, 4]);
    expect(newest.hasMore).toBe(true);
    expect(gateway.requests[0]?.query).toEqual({ limit: "3" });
  });

  it("continues back in time `before` the last item", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(history([1, 2, 3], false));

    const older = await kithwire.channels.messages.list(CHANNEL_ID, {
      before: 4,
    });

    expect(older.items.map((message) => message.id)).toEqual([3, 2, 1]);
    expect(older.hasMore).toBe(false);
    expect(gateway.requests[0]?.query).toEqual({ before: "4" });
  });

  it("reads forward `after` a Message, oldest first", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(history([7, 8], true));

    const newer = await kithwire.channels.messages.list(CHANNEL_ID, {
      after: 6,
    });

    expect(newer.items.map((message) => message.id)).toEqual([7, 8]);
    expect(newer.hasMore).toBe(true);
    expect(gateway.requests[0]?.query).toEqual({ after: "6" });
  });

  it("refuses `before` and `after` together, before sending anything", async () => {
    const { kithwire, gateway } = createTestClient();
    const both = { before: 9, after: 2 };

    await expect(
      // @ts-expect-error The types allow one of the two.
      kithwire.channels.messages.list(CHANNEL_ID, both),
    ).rejects.toThrow(
      new TypeError("Kithwire Admin API: give before or after, not both"),
    );
    expect(gateway.requests).toEqual([]);
  });
});

describe("channels.messages.listAll", () => {
  it("walks back from the newest Message, in the order list answers", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(
      history([5, 6], true),
      history([3, 4], true),
      history([1], false),
    );

    const messages = await collect(
      kithwire.channels.messages.listAll(CHANNEL_ID, { limit: 2 }),
    );

    expect(messages.map((message) => message.id)).toEqual([6, 5, 4, 3, 1]);
    expect(gateway.requests.map((request) => request.query)).toEqual([
      { limit: "2" },
      { limit: "2", before: "5" },
      { limit: "2", before: "3" },
    ]);
  });

  it("walks back from `before`", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(history([3, 4], true), history([1, 2], false));

    const messages = await collect(
      kithwire.channels.messages.listAll(CHANNEL_ID, { before: 5 }),
    );

    expect(messages.map((message) => message.id)).toEqual([4, 3, 2, 1]);
    expect(gateway.requests.map((request) => request.query)).toEqual([
      { before: "5" },
      { before: "3" },
    ]);
  });

  it("walks forward from `after`, oldest first", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(history([3, 4], true), history([5], false));

    const messages = await collect(
      kithwire.channels.messages.listAll(CHANNEL_ID, { after: 2, limit: 2 }),
    );

    expect(messages.map((message) => message.id)).toEqual([3, 4, 5]);
    expect(gateway.requests.map((request) => request.query)).toEqual([
      { limit: "2", after: "2" },
      { limit: "2", after: "4" },
    ]);
  });

  it("yields nothing for a Channel without Messages", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(history([], false));

    await expect(
      collect(kithwire.channels.messages.listAll(CHANNEL_ID)),
    ).resolves.toEqual([]);
  });
});
