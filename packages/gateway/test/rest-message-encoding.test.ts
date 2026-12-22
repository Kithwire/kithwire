import { randomUUID } from "node:crypto";
import { Schema } from "effect";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AttachmentRow } from "../src/db/attachments";
import { MessageRow } from "../src/db/message-row";
import { MessagePageBody } from "../src/rest/api/messages-api";
import { SearchBody } from "../src/rest/api/search-api";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";

// HttpApiBuilder's original JSON codec, before the optimized read responses.
const encodePage = Schema.encodeSync(Schema.toCodecJson(MessagePageBody));
const encodeSearch = Schema.encodeSync(Schema.toCodecJson(SearchBody));
const decodeRows = Schema.decodeUnknownSync(Schema.Array(MessageRow));
const pool = createFixturePool();
let gateway: TestGateway;
let channelId: string;
let headers: { Authorization: string };
let rows: ReadonlyArray<MessageRow>;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
  headers = { Authorization: `Bearer ${await generateTestJWT("encoding")}` };
  channelId = (
    await createChannel(gateway.httpUrl, [
      { user_id: "encoding", role: "member" },
    ])
  ).id;
  for (let i = 0; i < 53; i++) {
    await pool.query(
      `INSERT INTO messages (channel_id, sender_id, type, content, metadata,
        custom_type, client_msg_id, created_at, updated_at, parent_id)
       VALUES ($1, 'encoding', $2, $3, $4, $5, $6, $7, $8,
         (SELECT min(id) FROM messages WHERE channel_id = $1))`,
      [
        channelId,
        ["text", "file", "system", "custom"][i % 4],
        i === 0 ? null : `searchable ${i} "\\\n日本語 😀`,
        i % 2 === 0 ? null : { nested: { quote: '"', list: [1, null, true] } },
        i % 4 === 3 ? "card" : null,
        randomUUID(),
        "2026-01-02T03:04:05.123456+05:30",
        "2026-02-03T04:05:06.987654-04:00",
      ],
    );
  }
  const stored = await pool.query(
    "SELECT * FROM messages WHERE channel_id = $1 ORDER BY id",
    [channelId],
  );
  rows = decodeRows(
    stored.rows.map((row) => ({
      ...row,
      id: Number(row.id),
      parent_id: row.parent_id === null ? null : Number(row.parent_id),
    })),
  );
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool.end();
});

it("returns history byte-for-byte as the original schema encoder, including cursors and nulls", async () => {
  for (const [query, selected, hasMore] of [
    ["?limit=50", rows.slice(-50), true],
    [`?after=${rows[0]!.id}&limit=50`, rows.slice(1, 51), true],
    [`?before=${rows[3]!.id}&limit=50`, rows.slice(0, 3), false],
    [`?after=${rows.at(-1)!.id}`, [], false],
  ] as const) {
    const response = await fetch(
      `${gateway.httpUrl}/channels/${channelId}/messages${query}`,
      { headers },
    );
    const golden = JSON.stringify(
      encodePage({
        messages: selected.map((row) => ({ ...row, attachments: [] })),
        has_more: hasMore,
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe(golden);
  }
});

it("returns search byte-for-byte as the original schema encoder, omitting private row fields", async () => {
  for (const [query, selected] of [
    ["searchable", rows.slice(-50).reverse()],
    ["unmatched", []],
  ] as const) {
    const response = await fetch(
      `${gateway.httpUrl}/channels/${channelId}/messages/search?q=${query}&limit=50`,
      { headers },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      JSON.stringify(encodeSearch({ messages: selected })),
    );
  }
});

it("rejects a malformed stored row instead of emitting an unchecked response", async () => {
  const broken = await createChannel(gateway.httpUrl, [
    { user_id: "encoding", role: "member" },
  ]);
  await pool.query(
    `INSERT INTO messages (channel_id, sender_id, content, metadata, client_msg_id)
     VALUES ($1, 'encoding', 'malformed', '[]'::jsonb, $2)`,
    [broken.id, randomUUID()],
  );
  for (const suffix of ["", "/search?q=malformed"]) {
    const response = await fetch(
      `${gateway.httpUrl}/channels/${broken.id}/messages${suffix}`,
      { headers },
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Internal server error" });
  }
});

it("keeps attachment fields, signed URLs and row order byte-identical to the old encoder", async () => {
  const inserted = await pool.query(
    `INSERT INTO attachments (message_id, storage_key, file_name, mime_type, file_size, thumbnail_key, created_at)
     VALUES ($1, 'encoding/first.pdf', 'first.pdf', 'application/pdf', 123, NULL, '2026-01-01T00:00:00.123456Z'),
            ($2, 'encoding/second.png', '日本語.png', 'image/png', 456, 'encoding/thumb.png', '2026-01-01T00:00:00.987654Z')
     RETURNING *`,
    [rows.at(-1)!.id, rows.at(-3)!.id],
  );
  const attachments = Schema.decodeUnknownSync(Schema.Array(AttachmentRow))(
    inserted.rows.map((row) => ({
      ...row,
      id: Number(row.id),
      message_id: Number(row.message_id),
      file_size: Number(row.file_size),
    })),
  );
  const response = await fetch(
    `${gateway.httpUrl}/channels/${channelId}/messages?limit=50`,
    { headers },
  );
  expect(response.status).toBe(200);
  const body = await response.text();
  const decoded = Schema.decodeUnknownSync(Schema.toCodecJson(MessagePageBody))(
    JSON.parse(body),
  );
  const selected = rows.slice(-50).map((row) => ({
    ...row,
    attachments: attachments
      .filter((file) => file.message_id === row.id)
      .map((file) => {
        const actual = decoded.messages
          .flatMap((message) => message.attachments)
          .find((entry) => entry.id === file.id)!;
        expect(new URL(actual.url).pathname).toBe(
          `/kithwire-uploads/${file.storage_key}`,
        );
        expect(new URL(actual.url).searchParams.has("X-Amz-Signature")).toBe(
          true,
        );
        return { ...file, url: actual.url };
      }),
  }));
  expect(body).toBe(
    JSON.stringify(encodePage({ messages: selected, has_more: true })),
  );
});
