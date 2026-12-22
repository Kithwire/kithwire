import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import type WebSocket from "ws";
import { CONFIG_DEFAULTS } from "../src/config";
import { USERS_TOPIC } from "../src/fanout/notify-topics";
import { adminFetch, adminPath } from "./helpers/admin-auth";
import { clockGateway } from "./helpers/clock-gateway";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import { startPostgresProxy } from "./helpers/tcp-proxy";
import {
  createTestClient,
  sendFrame,
  waitForFrame,
  waitForMessage,
} from "./helpers/ws-client";

// Time stands still under clockGateway: no bucket refills during a test, so
// every count below is a bucket's whole size.
const PER_USER = CONFIG_DEFAULTS.rateLimitMessagesPerUserPerMin;
const PER_CHANNEL = CONFIG_DEFAULTS.rateLimitMessagesPerChannelPerMin;
const AGENT_MULTIPLIER = 3;

const pool = createFixturePool();
beforeAll(resetDatabase);
afterAll(() => pool.end());

const setMultiplier = async (
  httpUrl: string,
  userId: string,
  multiplier: number,
) => {
  const response = await adminFetch(
    httpUrl,
    "PUT",
    adminPath("default", `/users/${userId}`),
    { rate_limit_multiplier: multiplier },
  );
  return response;
};

const connect = async (wsUrl: string, userId: string) => {
  const ws = await createTestClient(wsUrl, await generateTestJWT(userId));
  await waitForMessage(ws, "connection.established");
  return ws;
};

// Sends one message and answers whether the gateway acknowledged it, or the
// error code it refused it with.
const send = async (ws: WebSocket, channelId: string) => {
  const ref = randomUUID();
  sendFrame(ws, {
    type: "message.send",
    ref,
    channel_id: channelId,
    client_msg_id: randomUUID(),
    content: "hello",
  });
  const reply = await waitForFrame(ws, (frame) => frame["ref"] === ref);
  return reply["type"] === "message.ack" ? "ack" : reply["code"];
};

// Sends `count` messages, one channel after another, and counts the replies.
const sendMany = async (
  ws: WebSocket,
  channelIds: ReadonlyArray<string>,
  count: number,
) => {
  const replies = new Map<unknown, number>();
  for (let i = 0; i < count; i++) {
    const reply = await send(ws, channelIds[i % channelIds.length]!);
    replies.set(reply, (replies.get(reply) ?? 0) + 1);
  }
  return Object.fromEntries(replies);
};

const channelsWith = (
  httpUrl: string,
  members: ReadonlyArray<string>,
  count: number,
) =>
  Promise.all(
    Array.from({ length: count }, () =>
      createChannel(
        httpUrl,
        members.map((user_id) => ({ user_id, role: "member" })),
      ).then((channel) => channel.id),
    ),
  );

describe("a User's rate limit multiplier", () => {
  it.effect(
    "lets an Agent send its multiple of the per-User limit across channels while an ordinary User is refused at the limit",
    () =>
      Effect.gen(function* () {
        const gateway = yield* clockGateway();
        yield* Effect.promise(async () => {
          const agent = `agent-${randomUUID()}`;
          const person = `person-${randomUUID()}`;
          await generateTestJWT(agent);
          const set = await setMultiplier(
            gateway.httpUrl,
            agent,
            AGENT_MULTIPLIER,
          );
          expect(set.status).toBe(200);
          expect(await set.json()).toMatchObject({
            rate_limit_multiplier: AGENT_MULTIPLIER,
          });
          // Enough channels that no channel's own bucket refuses the Agent.
          const agentChannels = await channelsWith(
            gateway.httpUrl,
            [agent, person],
            AGENT_MULTIPLIER,
          );
          const [personChannel] = await channelsWith(
            gateway.httpUrl,
            [person, agent],
            1,
          );
          const [agentWs, personWs] = await Promise.all([
            connect(gateway.wsUrl, agent),
            connect(gateway.wsUrl, person),
          ]);

          expect(
            await sendMany(
              agentWs,
              agentChannels,
              AGENT_MULTIPLIER * PER_USER + 1,
            ),
          ).toEqual({ ack: AGENT_MULTIPLIER * PER_USER, 4029: 1 });
          expect(
            await sendMany(personWs, [personChannel!], PER_USER + 1),
          ).toEqual({ ack: PER_USER, 4029: 1 });
          agentWs.close();
          personWs.close();
        });
      }),
    30000,
  );

  it.effect(
    "never raises the channel's own limit",
    () =>
      Effect.gen(function* () {
        const gateway = yield* clockGateway();
        yield* Effect.promise(async () => {
          const agent = `agent-${randomUUID()}`;
          await generateTestJWT(agent);
          expect(
            (await setMultiplier(gateway.httpUrl, agent, AGENT_MULTIPLIER))
              .status,
          ).toBe(200);
          const [channel] = await channelsWith(gateway.httpUrl, [agent], 1);
          const ws = await connect(gateway.wsUrl, agent);
          expect(await sendMany(ws, [channel!], PER_CHANNEL + 1)).toEqual({
            ack: PER_CHANNEL,
            4029: 1,
          });
          ws.close();
        });
      }),
    30000,
  );

  it.effect(
    "applies a change to a connected socket without a reconnect, from the database's notification and from the Admin API",
    () =>
      Effect.gen(function* () {
        const gateway = yield* clockGateway();
        yield* Effect.promise(async () => {
          const user = `person-${randomUUID()}`;
          await generateTestJWT(user);
          const channels = await channelsWith(gateway.httpUrl, [user], 2);
          const ws = await connect(gateway.wsUrl, user);
          expect(await sendMany(ws, channels, PER_USER + 1)).toEqual({
            ack: PER_USER,
            4029: 1,
          });

          // Written straight to the database, as another gateway's Admin API
          // would: only kithwire_users can tell this gateway.
          await pool.query(
            "UPDATE users SET rate_limit_multiplier = 2 WHERE application_id = 'default' AND id = $1",
            [user],
          );
          // Refused until the notification lands; the spent units are kept,
          // so the doubled bucket then holds one more limit's worth.
          await expect.poll(() => send(ws, channels[0]!)).toBe("ack");
          expect(await sendMany(ws, channels, PER_USER)).toEqual({
            ack: PER_USER - 1,
            4029: 1,
          });

          // Raised again through the Admin API, and audited.
          const raised = await setMultiplier(gateway.httpUrl, user, 3);
          expect(raised.status).toBe(200);
          expect(await sendMany(ws, channels, PER_USER + 1)).toEqual({
            ack: PER_USER,
            4029: 1,
          });
          const audited = await pool.query(
            "SELECT action, decision FROM audit_events WHERE target->>'path' = $1",
            [adminPath("default", `/users/${user}`)],
          );
          expect(audited.rows).toEqual([
            { action: "users.rate_limits", decision: "allow" },
          ]);
          ws.close();
        });
      }),
    30000,
  );

  it.effect(
    "refuses a multiplier outside 1 to 100, starts new Users at 1 and keeps it on other updates",
    () =>
      Effect.gen(function* () {
        const gateway = yield* clockGateway();
        yield* Effect.promise(async () => {
          const user = `person-${randomUUID()}`;
          for (const multiplier of [0, 101, 1.5])
            expect(
              (await setMultiplier(gateway.httpUrl, user, multiplier)).status,
            ).toBe(400);
          const path = adminPath("default", `/users/${user}`);
          const created = await adminFetch(gateway.httpUrl, "PUT", path, {});
          expect(await created.json()).toMatchObject({
            rate_limit_multiplier: 1,
          });
          expect((await setMultiplier(gateway.httpUrl, user, 7)).status).toBe(
            200,
          );
          const profile = await adminFetch(gateway.httpUrl, "PUT", path, {
            nickname: "Seven",
          });
          expect(await profile.json()).toMatchObject({
            nickname: "Seven",
            rate_limit_multiplier: 7,
          });
        });
      }),
    30000,
  );
});

// Waits until this gateway has handled every kithwire_users notification
// committed before now: one more change, to a marker User whose socket is
// refused until it lands, arrives after them on the same topic.
const awaitUsersNotifications = async (httpUrl: string, wsUrl: string) => {
  const marker = `marker-${randomUUID()}`;
  await generateTestJWT(marker);
  const [channel] = await channelsWith(httpUrl, [marker], 1);
  const ws = await connect(wsUrl, marker);
  await sendMany(ws, [channel!], PER_USER);
  await pool.query(
    "UPDATE users SET rate_limit_multiplier = 2 WHERE application_id = 'default' AND id = $1",
    [marker],
  );
  await expect.poll(() => send(ws, channel!)).toBe("ack");
  ws.close();
};

describe("a User deleted and created again", () => {
  it.effect(
    "starts from the new row's multiplier, not the deleted one's",
    () =>
      Effect.gen(function* () {
        const gateway = yield* clockGateway();
        yield* Effect.promise(async () => {
          const user = `person-${randomUUID()}`;
          await generateTestJWT(user);
          expect(
            (await setMultiplier(gateway.httpUrl, user, AGENT_MULTIPLIER))
              .status,
          ).toBe(200);
          const before = await channelsWith(gateway.httpUrl, [user], 1);
          const first = await connect(gateway.wsUrl, user);
          // Caches the multiplier.
          expect(await send(first, before[0]!)).toBe("ack");
          first.close();

          for (const statement of [
            "DELETE FROM sessions WHERE application_id = 'default' AND user_id = $1",
            "DELETE FROM channel_participants WHERE application_id = 'default' AND user_id = $1",
            "DELETE FROM users WHERE application_id = 'default' AND id = $1",
          ])
            await pool.query(statement, [user]);
          await awaitUsersNotifications(gateway.httpUrl, gateway.wsUrl);

          // Created again at the default multiplier: the configured bucket,
          // less the message already sent under this id.
          await generateTestJWT(user);
          const channels = await channelsWith(gateway.httpUrl, [user], 2);
          const again = await connect(gateway.wsUrl, user);
          expect(await sendMany(again, channels, PER_USER)).toEqual({
            ack: PER_USER - 1,
            4029: 1,
          });
          again.close();
        });
      }),
    30000,
  );
});

// The session sweep's interval (ws/session-revocation.ts), which bounds how
// long a cached multiplier is trusted when its notification cannot arrive.
const SWEEP_INTERVAL_MS = 60_000;

describe("a User's multiplier while the kithwire_users lane is down", () => {
  it.effect(
    "is read again within one session sweep, so a lowered limit refuses a connected socket",
    () =>
      Effect.gen(function* () {
        const proxy = yield* Effect.acquireRelease(
          Effect.promise(startPostgresProxy),
          (opened) => Effect.promise(() => opened.close()),
        );
        // No probe finds the frozen lane lost (and flushes on its
        // reconnect) while the test runs.
        const gateway = yield* clockGateway({
          databaseUrl: proxy.databaseUrl,
          listenerProbeIntervalMs: 3_600_000,
        });
        const { ws, channels } = yield* Effect.promise(async () => {
          const user = `agent-${randomUUID()}`;
          await generateTestJWT(user);
          expect(
            (await setMultiplier(gateway.httpUrl, user, AGENT_MULTIPLIER))
              .status,
          ).toBe(200);
          const channels = await channelsWith(gateway.httpUrl, [user], 2);
          const ws = await connect(gateway.wsUrl, user);
          // Caches the raised multiplier.
          expect(await send(ws, channels[0]!)).toBe("ack");
          expect(proxy.freezeConnectionsListeningTo(USERS_TOPIC)).toBe(1);
          // Lowered from another connection: this gateway hears nothing.
          await pool.query(
            "UPDATE users SET rate_limit_multiplier = 1 WHERE application_id = 'default' AND id = $1",
            [user],
          );
          return { ws, channels };
        });
        // A full bucket again, of whichever size the gateway believes.
        yield* TestClock.adjust(SWEEP_INTERVAL_MS);
        yield* Effect.promise(async () => {
          expect(await sendMany(ws, channels, PER_USER + 1)).toEqual({
            ack: PER_USER,
            4029: 1,
          });
          ws.close();
          proxy.thawOpenConnections();
        });
      }),
    30000,
  );
});
