import { beforeAll, expect, it } from "vitest";
import { adminPath } from "./helpers/admin-auth";
import { type Caller, useConsoleFixture } from "./helpers/admin-console";

const fixture = useConsoleFixture();

// The ids of every page of the list, page by page.
const pages = async (caller: Caller, query: string) => {
  const result: string[][] = [];
  let cursor: string | null = null;
  do {
    const page: {
      items: Array<{ id: string }>;
      next_cursor: string | null;
    } = await fixture.ok(
      caller,
      "GET",
      adminPath(
        "alpha",
        `/channels?${query}${cursor === null ? "" : `&cursor=${cursor}`}`,
      ),
    );
    result.push(page.items.map((item) => item.id));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return result;
};

let c1: string;
let c2: string;
let c3: string;
let quiet1: string;
let quiet2: string;

beforeAll(async () => {
  await fixture.user("alpha", "sam");
  c1 = await fixture.channel("alpha", ["sam"]);
  c2 = await fixture.channel("alpha", ["sam"], "sales");
  c3 = await fixture.channel("alpha", ["sam"]);
  quiet1 = await fixture.channel("alpha", ["sam"]);
  quiet2 = await fixture.channel("alpha", ["sam"], "sales");
  await fixture.channel("beta", []);
});

it("lists Channels by their last Message, as the dispatcher records it, those without Messages last", async () => {
  const key = await fixture.key("alpha", ["channels.read"]);
  // Sent one after another: each later than the one before.
  for (const id of [c2, c1, c3]) {
    const sent = await fixture.send("alpha", "sam", id, `in ${id}`);
    expect(await fixture.activityOf(id)).toBe(sent.created_at);
  }
  expect(await pages(key, "limit=2")).toEqual([
    [c3, c1],
    // The active Channels end inside this page; the quiet ones follow,
    // newest first.
    [c2, quiet2],
    [quiet1],
  ]);
  // A page that ends exactly with the last active Channel.
  expect(await pages(key, "limit=3&sort=last_activity")).toEqual([
    [c3, c1, c2],
    [quiet2, quiet1],
  ]);
  expect(await pages(key, "limit=50&type=sales")).toEqual([[c2, quiet2]]);
  const listed = await fixture.ok(key, "GET", adminPath("alpha", "/channels"));
  expect(
    listed.items.map((c: { last_message_at: string | null }) =>
      c.last_message_at === null ? null : "set",
    ),
  ).toEqual(["set", "set", "set", null, null]);
  expect(listed.items[0].last_message_at).toBe(await fixture.activityOf(c3));

  // A new Message moves its Channel to the front.
  const again = await fixture.send("alpha", "sam", c2, "again");
  await fixture.activityOf(c2, again.created_at);
  expect(await pages(key, "limit=50")).toEqual([[c2, c3, c1, quiet2, quiet1]]);
  const channel = await fixture.ok(
    key,
    "GET",
    adminPath("alpha", `/channels/${c2}`),
  );
  expect(channel.last_message_at).toBe(again.created_at);
  // `sort=created` ignores activity.
  expect(await pages(key, "sort=created&limit=50")).toEqual([
    [quiet2, quiet1, c3, c2, c1],
  ]);
});

it("refuses a cursor of the activity order under sort=created", async () => {
  const key = await fixture.key("alpha", ["channels.read"]);
  const first = await fixture.ok(
    key,
    "GET",
    adminPath("alpha", "/channels?limit=1"),
  );
  expect(first.next_cursor).not.toBeNull();
  expect(
    (
      await fixture.call(
        key,
        "GET",
        adminPath(
          "alpha",
          `/channels?sort=created&cursor=${first.next_cursor}`,
        ),
      )
    ).status,
  ).toBe(400);
});
