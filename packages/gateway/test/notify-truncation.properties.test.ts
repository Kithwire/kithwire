import { messageTopic } from "../src/fanout/notify-topics";
import { randomUUID } from "node:crypto";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import type pg from "pg";
import type WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  waitForFrame,
  waitForMessage,
} from "./helpers/ws-client";

// sql/012_sharded_notify_topics.sql: a payload over 7900 bytes with its channel
// name is truncated and the notifier re-reads the row.
const BOUNDARY_BYTES = 7900;

let gateway: TestGateway;
let pool: pg.Pool;
let channelId: string;
let receiver: WebSocket;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  gateway = await startTestGateway();
  channelId = (
    await createChannel(gateway.httpUrl, [
      { user_id: "notify-sender", role: "member" },
      { user_id: "notify-receiver", role: "member" },
    ])
  ).id;
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

// Units whose JSON escaping and UTF-8 size differ: 4-byte UTF-8, 3-byte,
// characters JSON escapes, and control characters that expand to \u00XX.
const unit = fc.constantFrom(
  "a",
  "\u{1F600}",
  "界",
  '"',
  "\\",
  "\n",
  "\u0001",
  "\u001f",
  " ",
);

// Text whose escaped JSON size lands within `spread` bytes of `target`.
const textNear = (target: number, spread: number) =>
  fc
    .tuple(
      fc.array(unit, { maxLength: 200 }),
      fc.integer({ min: target - spread, max: target + spread }),
    )
    .map(([units, size]) => {
      const head = units.join("");
      const escaped = Buffer.byteLength(JSON.stringify(head), "utf8");
      return head + "a".repeat(Math.max(0, size - escaped));
    });

// The other payload fields take about 350 bytes: these straddle the boundary.
const sizedContent = textNear(BOUNDARY_BYTES - 350, 300);
const sizedMetadata = textNear(BOUNDARY_BYTES - 360, 300).map((note) => ({
  note,
}));

describe("NOTIFY truncation", () => {
  it.each(["inserted", "updated"])(
    "uses exactly the shard topic budget for %s payloads",
    async (kind) => {
      const snapshot = {
        id: 1,
        channel_id: channelId,
        content: "",
        metadata: {},
      };
      const payload = async (content: string) =>
        (
          await pool.query(
            "SELECT message_notification_payload($1,$2::jsonb,'test') AS payload",
            [kind, { ...snapshot, content }],
          )
        ).rows[0].payload as string;
      const overhead = Buffer.byteLength(await payload(""));
      const content = "a".repeat(
        BOUNDARY_BYTES - Buffer.byteLength(messageTopic(channelId)) - overhead,
      );
      const atLimit = await payload(content);
      expect(
        Buffer.byteLength(atLimit) + Buffer.byteLength(messageTopic(channelId)),
      ).toBe(BOUNDARY_BYTES);
      expect(JSON.parse(atLimit)).not.toHaveProperty("truncated");
      const overLimit = await payload(content + "a");
      expect(JSON.parse(overLimit).truncated).toBe(true);
      expect(
        Buffer.byteLength(overLimit) +
          Buffer.byteLength(messageTopic(channelId)),
      ).toBeLessThan(BOUNDARY_BYTES);
    },
  );

  it("bounds UTF-8 payload bytes after JSON escaping for inserts and updates", async () => {
    await fc.assert(
      fc.asyncProperty(
        textNear(7900, 2000),
        fc.boolean(),
        async (content, edited) => {
          const result = await pool.query(
            "SELECT message_notification_payload($1,$2::jsonb,'test') AS payload",
            [
              edited ? "updated" : "inserted",
              {
                id: 1,
                channel_id: channelId,
                sender_id: "notify-sender",
                type: "text",
                content,
                metadata: { note: content },
                custom_type: null,
                client_msg_id: "test",
                parent_id: null,
                is_deleted: false,
                created_at: "2026-10-07T00:00:00Z",
                updated_at: "2026-10-07T00:00:00Z",
              },
            ],
          );
          const full = result.rows[0].payload;
          expect(
            Buffer.byteLength(full) +
              Buffer.byteLength(messageTopic(channelId)),
          ).toBeLessThanOrEqual(7900);
          expect(JSON.parse(full).truncated).toBe(true);
        },
      ),
      fuzzParameters(100),
    );
  });

  it(
    "delivers new and edited messages around the 7,900-byte boundary exactly as stored",
    async () => {
      receiver = await createTestClient(
        gateway.wsUrl,
        await generateTestJWT("notify-receiver"),
      );
      await waitForMessage(receiver, "connection.established");
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(
            sizedContent.map((content) => ({ content, metadata: {} })),
            sizedMetadata.map((metadata) => ({ content: "m", metadata })),
          ),
          fc.boolean(),
          async ({ content, metadata }, asEdit) => {
            const inserted = await pool.query(
              `INSERT INTO messages(channel_id,sender_id,type,content,metadata,client_msg_id)
               VALUES ($1,'notify-sender','text',$2,$3,$4) RETURNING id`,
              [
                channelId,
                asEdit ? "before" : content,
                asEdit ? {} : metadata,
                randomUUID(),
              ],
            );
            const id = Number(inserted.rows[0].id);
            const created = await waitForFrame(
              receiver,
              (f) => f["type"] === "message.new" && f["id"] === id,
              `message.new ${id}`,
            );
            let delivered = created;
            if (asEdit) {
              await pool.query(
                "UPDATE messages SET content=$2, metadata=$3, updated_at=NOW() WHERE id=$1",
                [id, content, metadata],
              );
              delivered = await waitForFrame(
                receiver,
                (f) => f["type"] === "message.updated" && f["id"] === id,
                `message.updated ${id}`,
              );
            }
            const stored = await pool.query(
              "SELECT content, metadata FROM messages WHERE id=$1",
              [id],
            );
            expect(delivered["content"]).toBe(stored.rows[0].content);
            expect(delivered["metadata"]).toEqual(stored.rows[0].metadata);
          },
        ),
        fuzzParameters(30),
      );
    },
    fuzzTimeout() ?? 60_000,
  );
});
