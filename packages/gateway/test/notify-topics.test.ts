import fc from "fast-check";
import { afterAll, expect, it } from "vitest";
import {
  GLOBAL_TOPICS,
  MESSAGE_TOPICS,
  isMessageTopic,
  messageTopic,
  topicsForLane,
} from "../src/fanout/notify-topics";
import { createFixturePool } from "./helpers/database";

const pool = createFixturePool();
afterAll(() => pool.end());

it.each([1, 3, 5, 256])(
  "partitions every shard and global topic exactly once across %i lanes",
  (lanes) => {
    const groups = Array.from({ length: lanes }, (_, lane) =>
      topicsForLane(lane, lanes),
    );
    const shards = groups.map((topics) => topics.filter(isMessageTopic));
    expect(shards.flat().sort()).toEqual(MESSAGE_TOPICS);
    expect(
      groups
        .flat()
        .filter((topic) => !isMessageTopic(topic))
        .sort(),
    ).toEqual([...GLOBAL_TOPICS].sort());
    for (const shardGroup of shards)
      expect([Math.floor(256 / lanes), Math.ceil(256 / lanes)]).toContain(
        shardGroup.length,
      );
    expect(groups.every((topics) => topics.length > 0)).toBe(true);
  },
);

it("matches the SQL shard function for random UUIDs", async () => {
  await fc.assert(
    fc.asyncProperty(fc.uuid(), async (id) => {
      const { rows } = await pool.query(
        "SELECT message_notify_topic($1::uuid) AS topic",
        [id],
      );
      expect(messageTopic(id)).toBe(rows[0].topic);
      expect(messageTopic(id.toUpperCase())).toBe(rows[0].topic);
    }),
    { numRuns: 64 },
  );
});
