import { randomUUID } from "node:crypto";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "../helpers/database";
import { fixtureBody } from "../helpers/fixture-body";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import {
  createTestClient,
  sendFrame,
  waitForFrame,
  waitForMessage,
} from "../helpers/ws-client";
import { FUZZ_GATEWAY_LIMITS } from "./frame-fuzzer";

const OTHER_APP = "alpha";
let gateway: TestGateway;
let pool: pg.Pool;
let tokens: { owner: string; peer: string; foreign: string };
let ids: {
  channel: string;
  ownMessage: number;
  peerMessage: number;
  foreignChannel: string;
  foreignMessage: number;
};

const rest = (token: string, method: string, path: string, body?: string) =>
  fetch(`${gateway.httpUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body }),
  });

const post = async (token: string, channel: string, content: string) => {
  const response = await rest(
    token,
    "POST",
    `/channels/${channel}/messages`,
    JSON.stringify({ client_msg_id: randomUUID(), content }),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: number }).id;
};

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  await pool.query(
    `INSERT INTO applications (id,name,policy) VALUES ($1,'Alpha','{"preset":"collaborative"}')
     ON CONFLICT (id) DO UPDATE SET policy = EXCLUDED.policy`,
    [OTHER_APP],
  );
  gateway = await startTestGateway(FUZZ_GATEWAY_LIMITS);
  tokens = {
    owner: await generateTestJWT("rest-owner"),
    peer: await generateTestJWT("rest-peer"),
    foreign: await generateTestJWT("rest-owner", OTHER_APP),
  };
  const create = async (token: string, members: string[]) => {
    const response = await rest(
      token,
      "POST",
      "/channels",
      await fixtureBody({
        type: "rest-fuzz",
        participants: members.map((user_id) => ({ user_id, role: "member" })),
      }),
    );
    return ((await response.json()) as { id: string }).id;
  };
  const channel = await create(tokens.owner, ["rest-owner", "rest-peer"]);
  const foreignChannel = await create(tokens.foreign, ["rest-owner"]);
  ids = {
    channel,
    ownMessage: await post(tokens.owner, channel, "mine"),
    peerMessage: await post(tokens.peer, channel, "theirs"),
    foreignChannel,
    foreignMessage: await post(tokens.foreign, foreignChannel, "secret"),
  };
}, 20000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

describe("REST properties Schemathesis cannot see", () => {
  it(
    "answers another application's ids with 404 and never its data",
    async () => {
      type Route = readonly [string, (c: string, m: number) => string];
      const routes = fc.constantFrom<Route>(
        ["GET", (c) => `/channels/${c}`],
        ["GET", (c) => `/channels/${c}/messages`],
        ["GET", (c) => `/channels/${c}/messages/search?q=secret`],
        ["GET", (c) => `/channels/${c}/read`],
        ["PATCH", (c, m) => `/channels/${c}/messages/${m}`],
        ["DELETE", (c, m) => `/channels/${c}/messages/${m}`],
        ["POST", (c) => `/channels/${c}/messages`],
      );
      await fc.assert(
        fc.asyncProperty(
          routes,
          fc.boolean(),
          async ([method, path], foreignChannel) => {
            // Either the other application's channel, or this application's
            // channel naming the other application's message.
            const channel = foreignChannel ? ids.foreignChannel : ids.channel;
            const body =
              method === "PATCH"
                ? JSON.stringify({ content: "overwritten" })
                : method === "POST"
                  ? JSON.stringify({
                      client_msg_id: randomUUID(),
                      content: "x",
                    })
                  : undefined;
            const response = await rest(
              tokens.owner,
              method,
              path(channel, ids.foreignMessage),
              body,
            );
            const text = await response.text();
            expect(text).not.toContain("secret");
            if (foreignChannel || method === "PATCH" || method === "DELETE")
              expect(response.status, `${method} ${text}`).toBe(404);
          },
        ),
        fuzzParameters(40),
      );
      const stored = await pool.query(
        "SELECT content, is_deleted FROM messages WHERE id = $1",
        [ids.foreignMessage],
      );
      expect(stored.rows[0]).toEqual({ content: "secret", is_deleted: false });
    },
    fuzzTimeout() ?? 60_000,
  );

  it(
    "lets only a message's sender edit it, and the sender or an admin delete it",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom("PATCH", "DELETE"),
          fc.string({ minLength: 1, maxLength: 20 }),
          async (method, content) => {
            const response = await rest(
              tokens.peer,
              method,
              `/channels/${ids.channel}/messages/${ids.ownMessage}`,
              method === "PATCH" ? JSON.stringify({ content }) : undefined,
            );
            expect(response.status).toBe(403);
          },
        ),
        fuzzParameters(30),
      );
      const stored = await pool.query(
        "SELECT content, is_deleted FROM messages WHERE id = $1",
        [ids.ownMessage],
      );
      expect(stored.rows[0]).toEqual({ content: "mine", is_deleted: false });
    },
    fuzzTimeout() ?? 60_000,
  );

  it(
    "accepts a message over REST exactly when it accepts it over the WebSocket",
    async () => {
      // ws-client closes its sockets after every test: this one is the test's.
      const ownerSocket = await createTestClient(gateway.wsUrl, tokens.owner);
      await waitForMessage(ownerSocket, "connection.established");
      const unit = fc.constantFrom("a", "\u{1F600}", "界");
      const content = fc
        .tuple(unit, fc.integer({ min: 4990, max: 5010 }))
        .map(([u, units]) => u.repeat(Math.ceil(units / u.length)));
      const metadata = fc.oneof(
        fc
          .integer({ min: 10200, max: 10260 })
          .map((bytes) => ({ blob: "x".repeat(bytes - 11) })),
        fc.integer({ min: 30, max: 34 }).map((depth) => {
          let value: unknown = 0;
          for (let i = 0; i < depth - 1; i++) value = [value];
          return { deep: value };
        }),
      );
      const attachments = fc.integer({ min: 0, max: 2 }).map((count) =>
        Array.from({ length: count }, (_, i) => ({
          storage_key: `apps/default/channels/x/files/${i}.pdf`,
          file_name: "f.pdf",
          mime_type: "application/pdf",
          file_size: 10,
        })),
      );
      const body = fc.oneof(
        content.map((c) => ({ content: c })),
        metadata.map((m) => ({ content: "x", metadata: m })),
        attachments.map((a) => ({ content: "x", attachments: a })),
      );
      await fc.assert(
        fc.asyncProperty(body, async (fields) => {
          const viaRest = await rest(
            tokens.owner,
            "POST",
            `/channels/${ids.channel}/messages`,
            JSON.stringify({ client_msg_id: randomUUID(), ...fields }),
          );
          const ref = randomUUID();
          sendFrame(ownerSocket, {
            type: "message.send",
            ref,
            channel_id: ids.channel,
            client_msg_id: randomUUID(),
            ...fields,
          });
          const reply = await waitForFrame(
            ownerSocket,
            (f) => f["ref"] === ref,
          );
          expect(
            reply["type"] === "message.ack",
            `REST ${viaRest.status}, WebSocket ${JSON.stringify(reply).slice(0, 200)}`,
          ).toBe(viaRest.status === 201);
        }),
        fuzzParameters(60),
      );
    },
    fuzzTimeout() ?? 60_000,
  );
});
