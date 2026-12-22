import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
});

const request = async (
  userId: string,
  method: string,
  path: string,
  body?: unknown,
) =>
  fetch(`${gateway.httpUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await generateTestJWT(userId)}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

// A channel of its own and one message `userId` sent in it.
const sentMessage = async (userId: string) => {
  const channel = await createChannel(gateway.httpUrl, [
    { user_id: userId, role: "member" },
  ]);
  const sent = await request(
    userId,
    "POST",
    `/channels/${channel.id}/messages`,
    {
      content: "original",
      client_msg_id: crypto.randomUUID(),
    },
  );
  const message = (await sent.json()) as { id: number };
  return {
    channelId: channel.id,
    messageId: message.id,
    path: `/channels/${channel.id}/messages/${message.id}`,
  };
};

const overTenKilobytes = { blob: "x".repeat(10_240) };

describe("REST message edits", () => {
  it("refuses metadata over 10KB, like a send", async () => {
    const { path } = await sentMessage("edit-cap");

    const edited = await request("edit-cap", "PATCH", path, {
      metadata: overTenKilobytes,
    });

    expect(edited.status).toBe(400);
    expect(await edited.json()).toEqual({ error: "Metadata exceeds 10KB" });
  });

  it("does not edit a deleted message", async () => {
    const { path } = await sentMessage("edit-deleted");
    expect((await request("edit-deleted", "DELETE", path)).status).toBe(204);

    const edited = await request("edit-deleted", "PATCH", path, {
      content: "resurrected",
    });

    expect(edited.status).toBe(404);
    expect(await edited.json()).toEqual({ error: "Message not found" });
  });
});

describe("REST message history", () => {
  it("refuses a page with both a before and an after cursor", async () => {
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "page-both", role: "member" },
    ]);

    const page = await request(
      "page-both",
      "GET",
      `/channels/${channel.id}/messages?before=10&after=1`,
    );

    expect(page.status).toBe(400);
    expect(((await page.json()) as { error: string }).error).toContain(
      "before and after cannot be combined",
    );
  });
});

it("announces REST deletion to a recipient on another gateway", async () => {
  const { path, channelId, messageId } = await sentMessage(
    "cross-gateway-delete",
  );
  const other = await startTestGateway();
  try {
    const receiver = await createTestClient(
      other.wsUrl,
      await generateTestJWT("cross-gateway-delete"),
    );
    await waitForMessage(receiver, "connection.established");
    const deleted = waitForMessage(receiver, "message.deleted");
    expect((await request("cross-gateway-delete", "DELETE", path)).status).toBe(
      204,
    );
    expect(await deleted).toEqual({
      type: "message.deleted",
      channel_id: channelId,
      id: messageId,
    });
  } finally {
    await other.stop();
  }
});

it("keeps the WS deleter's ref-less frame identical to the remote recipient's", async () => {
  const { channelId, messageId } = await sentMessage("ws-delete-contract");
  const other = await startTestGateway();
  try {
    const token = await generateTestJWT("ws-delete-contract");
    const sender = await createTestClient(gateway.wsUrl, token);
    const peer = await createTestClient(other.wsUrl, token);
    await Promise.all(
      [sender, peer].map((socket) =>
        waitForMessage(socket, "connection.established"),
      ),
    );
    const replies = [sender, peer].map((socket) =>
      waitForMessage(socket, "message.deleted"),
    );
    sendFrame(sender, {
      type: "message.delete",
      ref: "delete-contract",
      channel_id: channelId,
      message_id: messageId,
    });
    const frame = {
      type: "message.deleted",
      id: messageId,
      channel_id: channelId,
    };
    expect(await Promise.all(replies)).toEqual([frame, frame]);
    const repeated = waitForMessage(sender, "message.deleted");
    sendFrame(sender, {
      type: "message.delete",
      ref: "delete-again",
      channel_id: channelId,
      message_id: messageId,
    });
    expect(await repeated).toEqual(frame);
    sender.close();
    peer.close();
  } finally {
    await other.stop();
  }
});
