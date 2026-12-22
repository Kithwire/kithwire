import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { labelledSamples } from "./helpers/metrics";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { adminFetch } from "./helpers/admin-auth";
import {
  createTestClient,
  received,
  roundTrip,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
});

const admin = (method: string, path: string, body?: unknown) =>
  adminFetch(gateway.httpUrl, method, path, body);

describe("ephemeral frames", () => {
  it("silently drops unknown-channel ephemeral frames and permits member cleanup after a channel ends", async () => {
    expect(
      (
        await admin("PUT", "/admin/v1/applications/default/policy", {
          preset: "collaborative",
        })
      ).status,
    ).toBe(200);
    const tokens: string[] = [];
    for (const id of ["cleanup-author", "cleanup-reader"]) {
      expect(
        (await admin("PUT", `/admin/v1/applications/default/users/${id}`, {}))
          .status,
      ).toBe(200);
      const issued = await admin(
        "POST",
        `/admin/v1/applications/default/users/${id}/session-tokens`,
        {},
      );
      tokens.push(((await issued.json()) as { token: string }).token);
    }
    const created = await admin(
      "POST",
      "/admin/v1/applications/default/channels",
      {
        type: "cleanup",
        participants: [
          { user_id: "cleanup-author", role: "member" },
          { user_id: "cleanup-reader", role: "member" },
        ],
      },
    );
    expect(created.status).toBe(201);
    const channelId = ((await created.json()) as { id: string }).id;
    const author = await createTestClient(gateway.wsUrl, tokens[0]!);
    const reader = await createTestClient(gateway.wsUrl, tokens[1]!);
    await waitForMessage(author, "connection.established");
    await waitForMessage(reader, "connection.established");
    const streamId = randomUUID();
    const unknownChannel = randomUUID();
    const dropped = [
      { type: "read.update", last_read_msg_id: 1 },
      { type: "typing.start" },
      { type: "typing.stop" },
      {
        type: "stream.update",
        stream_id: streamId,
        kind: "text",
        text: "Unknown",
      },
      { type: "stream.end", stream_id: streamId, status: "cancelled" },
    ];
    for (const frame of dropped)
      sendFrame(author, { ...frame, channel_id: unknownChannel });
    // A later frame can overtake read.update. Wait for every handler to
    // finish before using a socket round trip to drain its outgoing frames.
    await expect
      .poll(
        async () => {
          const counts = await labelledSamples(
            gateway.httpUrl,
            "kithwire_ws_frames_total",
          );
          return dropped.map(
            ({ type }) => counts.get(`type="${type}",result="ok"`) ?? 0,
          );
        },
        { timeout: 5000 },
      )
      .toEqual(dropped.map(() => 1));
    await roundTrip(author);
    expect(received(author, "error")).toEqual([]);
    sendFrame(author, { type: "typing.start", channel_id: channelId });
    expect(await waitForMessage(reader, "typing.update")).toMatchObject({
      is_typing: true,
    });
    sendFrame(author, {
      type: "stream.update",
      channel_id: channelId,
      stream_id: streamId,
      kind: "text",
      text: "In progress",
    });
    await waitForMessage(reader, "stream.updated");
    expect(
      (
        await admin(
          "PATCH",
          `/admin/v1/applications/default/channels/${channelId}`,
          { status: "ended" },
        )
      ).status,
    ).toBe(200);
    sendFrame(author, { type: "typing.stop", channel_id: channelId });
    sendFrame(author, {
      type: "stream.end",
      channel_id: channelId,
      stream_id: streamId,
      status: "cancelled",
    });
    expect(await waitForMessage(reader, "typing.update", 1000)).toMatchObject({
      is_typing: false,
    });
    expect(await waitForMessage(reader, "stream.ended", 1000)).toMatchObject({
      status: "cancelled",
    });
    // Delivery can precede the handler's return. Observe completion before
    // the round trip drains anything it wrote to the author.
    await expect
      .poll(
        async () => {
          const counts = await labelledSamples(
            gateway.httpUrl,
            "kithwire_ws_frames_total",
          );
          return ["typing.stop", "stream.end"].map(
            (type) => counts.get(`type="${type}",result="ok"`) ?? 0,
          );
        },
        { timeout: 5000 },
      )
      .toEqual([2, 2]);
    await roundTrip(author);
    expect(received(author, "error")).toEqual([]);
  });
});
