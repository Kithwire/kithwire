import { describe, expect, it } from "vitest";
import { AuthError } from "../client/auth-error";
import { ChatClientImpl } from "../client/chat-client-impl";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

const channelId = "11111111-1111-4111-8111-111111111111";
const clientMsgId = "22222222-2222-4222-8222-222222222222";
const storedFile = {
  id: 9,
  channel_id: channelId,
  sender_id: "alice",
  type: "file",
  content: "report.pdf",
  metadata: {},
  client_msg_id: clientMsgId,
  created_at: "2026-10-05T00:00:00Z",
  attachments: [
    {
      id: 3,
      storage_key: "uploads/report.pdf",
      file_name: "report.pdf",
      mime_type: "application/pdf",
      file_size: 1024,
      url: "http://storage/report.pdf",
    },
  ],
};

function setup(responses: Response[], tokens = ["first", "second"]) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const transport = new StubTransport();
  const client = new ChatClientImpl(
    transport,
    "http://gw",
    async () => tokens.shift() ?? "spent",
    memoryStorage().storage,
    {},
    {
      fetch: async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        const response = responses.shift();
        if (!response) throw new Error("unexpected request");
        return response;
      },
    },
  );
  const body = (index: number) =>
    JSON.parse(String(requests[index]?.init.body ?? "null"));
  const token = (index: number) =>
    (requests[index]?.init.headers as Record<string, string>).Authorization;
  return { client, requests, body, token };
}

describe("file messages", () => {
  it("presigns an upload with the file's details", async () => {
    const { client, requests, body } = setup([
      Response.json({
        upload_url: "http://storage/put",
        storage_key: "uploads/report.pdf",
        expires_at: "2026-10-05T01:00:00Z",
      }),
    ]);
    await expect(
      client.requestUpload(channelId, {
        fileName: "report.pdf",
        mimeType: "application/pdf",
        fileSize: 1024,
      }),
    ).resolves.toEqual({
      uploadUrl: "http://storage/put",
      storageKey: "uploads/report.pdf",
      expiresAt: "2026-10-05T01:00:00Z",
    });
    expect(requests[0]?.url).toBe(`http://gw/channels/${channelId}/uploads`);
    expect(body(0)).toEqual({
      file_name: "report.pdf",
      mime_type: "application/pdf",
      file_size: 1024,
    });
  });

  it("posts the uploaded files as a file message and returns the stored row", async () => {
    const { client, requests, body } = setup([
      Response.json(storedFile, { status: 201 }),
    ]);
    const sent = await client.sendFileMessage(channelId, {
      clientMsgId,
      attachments: [
        {
          storageKey: "uploads/report.pdf",
          fileName: "report.pdf",
          mimeType: "application/pdf",
          fileSize: 1024,
        },
      ],
    });
    expect(requests[0]?.url).toBe(`http://gw/channels/${channelId}/messages`);
    expect(body(0)).toEqual({
      type: "file",
      client_msg_id: clientMsgId,
      attachments: [
        {
          storage_key: "uploads/report.pdf",
          file_name: "report.pdf",
          mime_type: "application/pdf",
          file_size: 1024,
        },
      ],
    });
    expect(sent).toMatchObject({
      id: 9,
      type: "file",
      attachments: [{ id: 3, storageKey: "uploads/report.pdf" }],
    });
  });

  it("refreshes a refused credential once, then fails the session", async () => {
    const { client, requests, token } = setup([
      new Response("{}", { status: 401 }),
      new Response("{}", { status: 401 }),
    ]);
    const failures: AuthError[] = [];
    client.onAuthError((error) => failures.push(error));
    await expect(
      client.sendFileMessage(channelId, { attachments: [] }),
    ).rejects.toBeInstanceOf(AuthError);
    expect(requests.map((_, index) => token(index))).toEqual([
      "Bearer first",
      "Bearer second",
    ]);
    expect(failures).toHaveLength(1);
    expect(client.connectionState).toBe("unauthorized");
  });
});

describe("REST paths", () => {
  it("encodes the channel id as one path segment", async () => {
    const { client, requests } = setup([new Response(null, { status: 204 })]);
    await client.deleteMessage("../users", 3);
    expect(requests[0]?.url).toBe("http://gw/channels/..%2Fusers/messages/3");
  });
});
