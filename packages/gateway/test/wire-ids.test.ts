import { fixtureBody } from "./helpers/fixture-body";
import { afterAll, beforeAll, expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { uploadFile } from "./helpers/uploads";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

// BIGINT columns must reach clients as JSON numbers, never strings or bigints.

interface AttachmentBody {
  id: number;
  message_id?: number;
  file_size: number;
}

interface MessageBody {
  id: number;
  parent_id: number | null;
  attachments: AttachmentBody[];
}

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 10000);

const headers = async (userId: string) => ({
  Authorization: `Bearer ${await generateTestJWT(userId)}`,
  "Content-Type": "application/json",
});

const FILE = { file_name: "report.pdf", file_size: 2048 };

function expectAttachmentNumbers(attachment: AttachmentBody): void {
  expect(attachment.id).toEqual(expect.any(Number));
  expect(attachment.file_size).toBe(FILE.file_size);
}

it("carries BIGINT ids as JSON numbers over REST and WebSocket", async () => {
  const created = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: await headers("ids-sender"),
    body: await fixtureBody({
      type: "wire-ids",
      participants: [
        { user_id: "ids-sender", role: "member" },
        { user_id: "ids-receiver", role: "member" },
      ],
    }),
  });
  expect(created.status).toBe(201);
  const channel = (await created.json()) as { id: string };
  const fetched = await fetch(`${gateway.httpUrl}/channels/${channel.id}`, {
    headers: await headers("ids-sender"),
  });
  expect(fetched.status).toBe(200);
  expect(((await fetched.json()) as { id: string }).id).toBe(channel.id);

  const sender = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("ids-sender"),
  );
  const receiver = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("ids-receiver"),
  );
  await waitForMessage(sender, "connection.established");
  await waitForMessage(receiver, "connection.established");

  sendFrame(sender, {
    type: "message.send",
    ref: "wire-ids-text",
    channel_id: channel.id,
    client_msg_id: crypto.randomUUID(),
    content: "hello",
  });
  const ack = await waitForMessage(sender, "message.ack");
  expect(ack["id"]).toEqual(expect.any(Number));
  const live = await waitForMessage(receiver, "message.new");
  expect(live["id"]).toBe(ack["id"]);

  const uploaded = await uploadFile(
    gateway.httpUrl,
    channel.id,
    "ids-sender",
    FILE.file_name,
    "x".repeat(FILE.file_size),
  );
  const fileResponse = await fetch(
    `${gateway.httpUrl}/channels/${channel.id}/messages`,
    {
      method: "POST",
      headers: await headers("ids-sender"),
      body: await fixtureBody({
        type: "file",
        client_msg_id: crypto.randomUUID(),
        parent_id: ack["id"],
        attachments: [uploaded],
      }),
    },
  );
  expect(fileResponse.status).toBe(201);
  const file = (await fileResponse.json()) as MessageBody;
  expect(file.id).toEqual(expect.any(Number));
  expect(file.parent_id).toBe(ack["id"]);
  expectAttachmentNumbers(file.attachments[0]!);
  const liveFile = await waitForMessage(receiver, "message.new");
  expect(liveFile["id"]).toBe(file.id);
  expectAttachmentNumbers((liveFile["attachments"] as AttachmentBody[])[0]!);

  const page = await fetch(
    `${gateway.httpUrl}/channels/${channel.id}/messages`,
    { headers: await headers("ids-receiver") },
  );
  const { messages } = (await page.json()) as { messages: MessageBody[] };
  expect(messages.map((message) => message.id)).toEqual([ack["id"], file.id]);
  expectAttachmentNumbers(messages[1]!.attachments[0]!);
  expect(messages[1]!.attachments[0]!.message_id).toBe(file.id);

  await fetch(`${gateway.httpUrl}/channels/${channel.id}/read`, {
    method: "POST",
    headers: await headers("ids-receiver"),
    body: await fixtureBody({ last_read_msg_id: file.id }),
  });
  const receipts = await fetch(
    `${gateway.httpUrl}/channels/${channel.id}/read`,
    { headers: await headers("ids-sender") },
  );
  expect(
    (
      (await receipts.json()) as {
        receipts: Array<{ last_read_msg_id: number }>;
      }
    ).receipts[0]?.last_read_msg_id,
  ).toBe(file.id);

  sendFrame(receiver, {
    type: "sync.request",
    channels: [{ channel_id: channel.id, last_msg_id: 0 }],
  });
  const sync = await waitForMessage(receiver, "sync.response");
  const synced = sync["messages"] as MessageBody[];
  expect(synced.map((message) => message.id)).toEqual([ack["id"], file.id]);
  expect(synced[1]!.parent_id).toBe(ack["id"]);
  expectAttachmentNumbers(synced[1]!.attachments[0]!);
});

it("relays ids a client sent as decimal strings as JSON numbers", async () => {
  const created = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: await headers("strid-sender"),
    body: await fixtureBody({
      type: "wire-ids",
      participants: [
        { user_id: "strid-sender", role: "member" },
        { user_id: "strid-receiver", role: "member" },
      ],
    }),
  });
  const channel = (await created.json()) as { id: string };
  const sender = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("strid-sender"),
  );
  const receiver = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT("strid-receiver"),
  );
  await waitForMessage(sender, "connection.established");
  await waitForMessage(receiver, "connection.established");
  sendFrame(sender, {
    type: "message.send",
    ref: "strid",
    channel_id: channel.id,
    client_msg_id: crypto.randomUUID(),
    content: "to be read and deleted",
  });
  const id = (await waitForMessage(sender, "message.ack"))["id"] as number;
  await waitForMessage(receiver, "message.new");

  sendFrame(receiver, {
    type: "read.update",
    channel_id: channel.id,
    last_read_msg_id: String(id),
  });
  const read = await waitForMessage(sender, "read.updated");
  expect(read["last_read_msg_id"]).toBe(id);

  sendFrame(sender, {
    type: "message.delete",
    ref: "strid-delete",
    channel_id: channel.id,
    message_id: String(id),
  });
  const deleted = await waitForMessage(receiver, "message.deleted");
  expect(deleted["id"]).toBe(id);
});
