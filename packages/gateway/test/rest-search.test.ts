import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";

const SEARCHES_PER_USER = 3;
const pool = createFixturePool();
let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway({
    rateLimitSearchesPerUserPerMin: SEARCHES_PER_USER,
  });
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool.end();
});

interface Seeded {
  content: string | null;
  deleted?: boolean;
  type?: "text" | "file";
}

// Stores messages in the given order (ascending ids) and returns their ids.
const store = async (channelId: string, messages: ReadonlyArray<Seeded>) => {
  const ids: number[] = [];
  for (const { content, deleted = false, type = "text" } of messages) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO messages (channel_id, sender_id, type, content, client_msg_id, is_deleted)
       VALUES ($1, 'searcher', $2, $3, $4, $5) RETURNING id`,
      [channelId, type, content, randomUUID(), deleted],
    );
    ids.push(Number(rows[0]!.id));
  }
  return ids;
};

interface SearchOptions {
  limit?: number;
  user?: string;
}

const searchResponse = async (
  channelId: string,
  q: string,
  { limit, user = "searcher" }: SearchOptions = {},
) => {
  const query = new URLSearchParams({ q });
  if (limit !== undefined) query.set("limit", String(limit));
  return fetch(
    `${gateway.httpUrl}/channels/${channelId}/messages/search?${query}`,
    { headers: { Authorization: `Bearer ${await generateTestJWT(user)}` } },
  );
};

// The ids found, newest first.
const search = async (
  channelId: string,
  q: string,
  options: SearchOptions = {},
) => {
  const response = await searchResponse(channelId, q, options);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    messages: Array<{ id: number; content: string | null }>;
  };
  return body.messages.map((message) => message.id);
};

const searcherChannel = (user = "searcher") =>
  createChannel(gateway.httpUrl, [{ user_id: user, role: "member" }]);

describe("GET /channels/:id/messages/search", () => {
  it("finds the channel's live messages matching every word, English-stemmed, newest first", async () => {
    const channel = await searcherChannel();
    const other = await searcherChannel();
    const [running, ran, both, , , runner] = await store(channel.id, [
      { content: "Running the migration tonight" },
      { content: "the migration ran" },
      { content: "runs before the migrations" },
      { content: "running migration, retracted", deleted: true },
      { content: "nothing to see" },
      { content: "a running joke" },
      { content: null, type: "file" },
    ]);
    await store(other.id, [{ content: "running migration elsewhere" }]);

    expect(await search(channel.id, "migrations running")).toEqual([
      both,
      running,
    ]);
    expect(await search(channel.id, "run")).toEqual([runner, both, running]);
    expect(await search(channel.id, "migration")).toEqual([both, ran, running]);
  });

  it("answers at most `limit` matches, the newest", async () => {
    const channel = await searcherChannel("search-limit");
    const ids = await store(
      channel.id,
      Array.from({ length: 5 }, (_, i) => ({ content: `release note ${i}` })),
    );

    expect(
      await search(channel.id, "release", { limit: 2, user: "search-limit" }),
    ).toEqual(ids.slice(-2).reverse());
  });

  it("finds nothing for a query of stop words only", async () => {
    const channel = await searcherChannel("search-stop-words");
    await store(channel.id, [{ content: "the and of" }]);

    expect(
      await search(channel.id, "the of", { user: "search-stop-words" }),
    ).toEqual([]);
  });

  it("answers 429 once the user's search bucket is spent", async () => {
    const channel = await searcherChannel("search-burst");
    for (let i = 0; i < SEARCHES_PER_USER; i++)
      await search(channel.id, "anything", { user: "search-burst" });

    const refused = await searchResponse(channel.id, "anything", {
      user: "search-burst",
    });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "Rate limit exceeded" });
  });

  it("answers 503 when the search outlives its statement timeout", async () => {
    const channel = await searcherChannel("search-slow");
    // A search that cannot finish: the table is locked until the answer.
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE messages IN ACCESS EXCLUSIVE MODE");
      const answer = await searchResponse(channel.id, "anything", {
        user: "search-slow",
      });
      expect(answer.status).toBe(503);
      expect(await answer.json()).toEqual({ error: "Search timed out" });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
  }, 15_000);
});
