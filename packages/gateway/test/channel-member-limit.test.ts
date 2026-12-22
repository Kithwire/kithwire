import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { adminFetch } from "./helpers/admin-auth";

// A channel holds at most CHANNEL_MAX_MEMBERS active members: the default 100
// on `gateway`, 3 on `small`, where one creation request can reach it.
const LIMIT = 100;
const SMALL_LIMIT = 3;
const channels = "/admin/v1/applications/default/channels";

let gateway: TestGateway;
let small: TestGateway;
let pool: pg.Pool;

interface Room {
  id: string;
  members: string[];
}

const full = (limit: number) => ({
  error: `Channel is full: a channel has at most ${limit} members`,
  max_members: limit,
});

const freshUsers = (count: number) => {
  const prefix = randomUUID().slice(0, 8);
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
};

const provision = (ids: ReadonlyArray<string>) =>
  pool.query(
    "INSERT INTO users (application_id,id,nickname) SELECT 'default', id, id FROM unnest($1::text[]) AS id ON CONFLICT DO NOTHING",
    [ids],
  );

const provisioned = async (count: number) => {
  const ids = freshUsers(count);
  await provision(ids);
  return ids;
};

const newUser = async () => (await provisioned(1))[0]!;

// A channel with `size` active members, its creator first.
async function roomOf(size: number): Promise<Room> {
  const members = freshUsers(size);
  await provision(members);
  const created = await adminFetch(gateway.httpUrl, "POST", channels, {
    type: "room",
    participants: [{ user_id: members[0], role: "member" }],
  });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await pool.query(
    "INSERT INTO channel_participants (application_id,channel_id,user_id,role) SELECT 'default', $1, user_id, 'member' FROM unnest($2::text[]) AS user_id",
    [id, members.slice(1)],
  );
  return { id, members };
}

const activeMembers = async (room: Room) =>
  (
    await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM channel_participants WHERE channel_id = $1 AND left_at IS NULL",
      [room.id],
    )
  ).rows[0]?.count;

const adminAdd = (room: Room, userId: string) =>
  adminFetch(gateway.httpUrl, "POST", `${channels}/${room.id}/participants`, {
    user_id: userId,
    role: "member",
  });

// Added by the room's creator, a member allowed member.add (resetDatabase).
const clientAdd = async (room: Room, userId: string) =>
  fetch(`${gateway.httpUrl}/channels/${room.id}/participants`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await generateTestJWT(room.members[0]!)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ user_id: userId, role: "member" }),
  });

const expectFull = async (response: Response, limit = LIMIT) => {
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual(full(limit));
};

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  // Every racing add holds a pooled connection while it waits.
  gateway = await startTestGateway({ dbPoolMax: 40 });
  small = await startTestGateway({ channelMaxMembers: SMALL_LIMIT });
}, 15000);

afterAll(async () => {
  await small?.stop();
  await gateway?.stop();
  await pool?.end();
});

describe.each([
  { route: "client", add: clientAdd },
  { route: "Admin API", add: adminAdd },
])("adding a participant over the $route route", ({ add }) => {
  it("admits the 100th member and refuses the 101st", async () => {
    const room = await roomOf(LIMIT - 1);

    expect((await add(room, await newUser())).status).toBe(201);
    await expectFull(await add(room, await newUser()));
    expect(await activeMembers(room)).toBe(LIMIT);
  });

  it("re-adds a member of a full channel without counting it twice", async () => {
    const room = await roomOf(LIMIT);

    expect((await add(room, room.members[LIMIT - 1]!)).status).toBe(201);
    expect(await activeMembers(room)).toBe(LIMIT);
  });

  it("counts only active members, so a member who left frees a seat until they return", async () => {
    const room = await roomOf(LIMIT);
    const leaver = room.members[1]!;
    await pool.query(
      "UPDATE channel_participants SET left_at = NOW() WHERE channel_id = $1 AND user_id = $2",
      [room.id, leaver],
    );

    expect((await add(room, leaver)).status).toBe(201);
    await expectFull(await add(room, await newUser()));
    expect(await activeMembers(room)).toBe(LIMIT);
  });

  it("refuses new members of a channel already over the limit and removes nobody", async () => {
    const room = await roomOf(LIMIT + 5);

    await expectFull(await add(room, await newUser()));
    expect((await add(room, room.members[1]!)).status).toBe(201);
    expect(await activeMembers(room)).toBe(LIMIT + 5);
  });
});

const RACERS = 20;

// Until `count` statements of this database wait on a lock.
async function awaitLockWaiters(count: number) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const { rows } = await pool.query<{ waiting: number }>(
      "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (rows[0]!.waiting >= count) return;
    if (Date.now() > deadline)
      throw new Error(`${rows[0]!.waiting} of ${count} adds waited on a lock`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("concurrent adds to a channel one seat short of the limit", () => {
  // The channel row locked FOR UPDATE holds every add until all of them are
  // in flight: an add that counted before inserting would then count 99 and
  // wait only on its insert's foreign key, so all would be admitted.
  it("admit exactly one", async () => {
    const room = await roomOf(LIMIT - 1);
    const racers = await provisioned(RACERS);
    const holder = await pool.connect();
    let responses: Promise<Response[]> | undefined;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM channels WHERE id = $1 FOR UPDATE", [
        room.id,
      ]);
      responses = Promise.all(
        racers.map((user, index) =>
          index % 2 === 0 ? adminAdd(room, user) : clientAdd(room, user),
        ),
      );
      await awaitLockWaiters(RACERS);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }

    const statuses = (await responses).map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 400)).toHaveLength(
      RACERS - 1,
    );
    expect(await activeMembers(room)).toBe(LIMIT);
  });
});

describe("creating a channel", () => {
  const participants = (ids: ReadonlyArray<string>) =>
    ids.map((user_id) => ({ user_id, role: "member" }));

  it("over the Admin API route admits the limit and refuses one more", async () => {
    const create = async (count: number) =>
      adminFetch(small.httpUrl, "POST", channels, {
        type: "room",
        participants: participants(await provisioned(count)),
      });

    expect((await create(SMALL_LIMIT)).status).toBe(201);
    await expectFull(await create(SMALL_LIMIT + 1), SMALL_LIMIT);
  });

  it("over the client route counts the creator it adds", async () => {
    const create = async (listed: number) => {
      const [creator, ...others] = await provisioned(listed + 1);
      return fetch(`${small.httpUrl}/channels`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await generateTestJWT(creator!)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          type: "room",
          participants: participants(others),
        }),
      });
    };

    expect((await create(SMALL_LIMIT - 1)).status).toBe(201);
    await expectFull(await create(SMALL_LIMIT), SMALL_LIMIT);
  });
});
