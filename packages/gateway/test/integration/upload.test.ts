import { fixtureBody } from "../helpers/fixture-body";
import { resetDatabase } from "../helpers/database";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { generateTestJWT } from "../helpers/jwt";
import { sendFileMessage, uploadFile } from "../helpers/uploads";
import { createTestClient, waitForMessage } from "../helpers/ws-client";

let gateway: TestGateway;

async function authHeader(userId: string) {
  return {
    Authorization: `Bearer ${await generateTestJWT(userId)}`,
    "Content-Type": "application/json",
  };
}

async function createChannel(
  participants: Array<{ user_id: string; role: string }>,
) {
  const res = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: await authHeader(participants[0]!.user_id),
    body: await fixtureBody({ type: "upload-test", participants }),
  });
  return (await res.json()) as { id: string };
}

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 15000);

describe("File Upload E2E", () => {
  it("presigned PUT URL contains S3 signature", async () => {
    const ch = await createChannel([{ user_id: "up1", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("up1"),
      body: await fixtureBody({
        file_name: "test.jpg",
        mime_type: "image/jpeg",
        file_size: 1024,
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["upload_url"]).toBeTruthy();
    expect(String(body["upload_url"])).toMatch(/X-Amz-Signature/);
    expect(body["storage_key"]).toMatch(/channels\/.+\/files\/.+\.jpg/);
    expect(body["expires_at"]).toBeTruthy();
  });

  it("presigned PUT → upload to RustFS → file exists", async () => {
    const ch = await createChannel([{ user_id: "up2", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("up2"),
      body: await fixtureBody({
        file_name: "tiny.pdf",
        mime_type: "application/pdf",
        file_size: 5,
      }),
    });
    expect(res.status).toBe(201);
    const { upload_url } = (await res.json()) as { upload_url: string };

    // PUT a small payload to the presigned URL
    const putRes = await fetch(upload_url, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      body: "hello",
    });
    expect(putRes.ok).toBe(true);
  });

  it("presigned PUT refuses a body larger than the size it was granted for", async () => {
    const ch = await createChannel([{ user_id: "up-size", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("up-size"),
      body: await fixtureBody({
        file_name: "tiny.pdf",
        mime_type: "application/pdf",
        file_size: 5,
      }),
    });
    const { upload_url } = (await res.json()) as { upload_url: string };

    const oversized = await fetch(upload_url, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      body: "hello, and a lot more than five bytes",
    });

    expect(oversized.status).toBe(403);
  });

  it("limits a file by its extension, whatever MIME type it declares", async () => {
    const ch = await createChannel([{ user_id: "up-kind", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("up-kind"),
      body: await fixtureBody({
        file_name: "large.pdf",
        mime_type: "video/mp4",
        file_size: 50 * 1024 * 1024,
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "File size exceeds 25MB limit",
    });
  });

  it("send file message with attachments → response includes attachment with url", async () => {
    const ch = await createChannel([{ user_id: "up3", role: "admin" }]);
    const file = await uploadFile(gateway.httpUrl, ch.id, "up3", "doc.pdf");

    const msgRes = await sendFileMessage(gateway.httpUrl, ch.id, "up3", file);
    expect(msgRes.status).toBe(201);
    const msg = (await msgRes.json()) as Record<string, unknown>;
    expect(msg["type"]).toBe("file");
    const attachments = msg["attachments"] as Array<Record<string, unknown>>;
    expect(attachments).toHaveLength(1);
    expect(attachments[0]!["file_name"]).toBe("doc.pdf");
    // The gateway's own copy of the upload, not the key its URL wrote.
    expect(attachments[0]!["storage_key"]).toMatch(
      new RegExp(`^apps/default/channels/${ch.id}/files/.+\\.pdf$`),
    );
    expect(attachments[0]!["storage_key"]).not.toBe(
      file.storage_key.replace(/^uploads\//, ""),
    );
    expect(attachments[0]!["url"]).toBeTruthy();
    expect(String(attachments[0]!["url"])).toMatch(/X-Amz-Signature/);
  });

  it("serves and describes a file by its allowed extension, not its declared type", async () => {
    const ch = await createChannel([{ user_id: "up-html", role: "admin" }]);
    const html = "<script>parent.document.title='owned'</script>";
    const size = new TextEncoder().encode(html).length;
    const uploadRes = await fetch(
      `${gateway.httpUrl}/channels/${ch.id}/uploads`,
      {
        method: "POST",
        headers: await authHeader("up-html"),
        body: await fixtureBody({
          file_name: "report.pdf",
          mime_type: "text/html",
          file_size: size,
        }),
      },
    );
    const { upload_url, storage_key } = (await uploadRes.json()) as {
      upload_url: string;
      storage_key: string;
    };
    const putRes = await fetch(upload_url, {
      method: "PUT",
      headers: { "Content-Type": "text/html" },
      body: html,
    });
    expect(putRes.ok).toBe(true);

    const msgRes = await fetch(
      `${gateway.httpUrl}/channels/${ch.id}/messages`,
      {
        method: "POST",
        headers: await authHeader("up-html"),
        body: await fixtureBody({
          type: "file",
          content: "report.pdf",
          client_msg_id: crypto.randomUUID(),
          attachments: [
            {
              storage_key,
              file_name: "report.pdf",
              mime_type: "text/html",
              file_size: size,
            },
          ],
        }),
      },
    );
    expect(msgRes.status).toBe(201);
    const [attachment] = (
      (await msgRes.json()) as {
        attachments: Array<{ mime_type: string; url: string }>;
      }
    ).attachments;
    expect(attachment!.mime_type).toBe("application/pdf");
    const download = await fetch(attachment!.url);
    expect(download.headers.get("content-type")).toBe("application/pdf");
  });

  it("GET /messages returns file messages with attachments including url", async () => {
    const ch = await createChannel([{ user_id: "up4", role: "admin" }]);
    const file = await uploadFile(gateway.httpUrl, ch.id, "up4", "image.png");
    expect(
      (await sendFileMessage(gateway.httpUrl, ch.id, "up4", file)).status,
    ).toBe(201);

    // Also send a text message for mixed results
    await fetch(`${gateway.httpUrl}/channels/${ch.id}/messages`, {
      method: "POST",
      headers: await authHeader("up4"),
      body: await fixtureBody({
        type: "text",
        content: "just text",
        client_msg_id: crypto.randomUUID(),
      }),
    });

    // Fetch messages
    const getRes = await fetch(
      `${gateway.httpUrl}/channels/${ch.id}/messages`,
      {
        headers: await authHeader("up4"),
      },
    );
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(body.messages.length).toBe(2);

    const fileMsg = body.messages.find((m) => m["type"] === "file")!;
    expect(fileMsg).toBeDefined();
    const attachments = fileMsg["attachments"] as Array<
      Record<string, unknown>
    >;
    expect(attachments).toHaveLength(1);
    expect(attachments[0]!["url"]).toBeTruthy();

    const textMsg = body.messages.find((m) => m["type"] === "text")!;
    expect(textMsg).toBeDefined();
    expect((textMsg["attachments"] as unknown[]).length).toBe(0);
  });

  it("rejects file message with empty attachments array", async () => {
    const ch = await createChannel([{ user_id: "up5", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/messages`, {
      method: "POST",
      headers: await authHeader("up5"),
      body: await fixtureBody({
        type: "file",
        content: "missing attachment",
        client_msg_id: crypto.randomUUID(),
        attachments: [],
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/attachment/i);
  });

  it("rejects file message with more than one attachment", async () => {
    const ch = await createChannel([{ user_id: "up6", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/messages`, {
      method: "POST",
      headers: await authHeader("up6"),
      body: await fixtureBody({
        type: "file",
        content: "too many",
        client_msg_id: crypto.randomUUID(),
        attachments: [
          {
            storage_key: "a",
            file_name: "a.jpg",
            mime_type: "image/jpeg",
            file_size: 100,
          },
          {
            storage_key: "b",
            file_name: "b.jpg",
            mime_type: "image/jpeg",
            file_size: 100,
          },
        ],
      }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects attachment with invalid field types", async () => {
    const ch = await createChannel([{ user_id: "up8", role: "admin" }]);
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/messages`, {
      method: "POST",
      headers: await authHeader("up8"),
      body: await fixtureBody({
        type: "file",
        content: "bad fields",
        client_msg_id: crypto.randomUUID(),
        attachments: [
          {
            storage_key: 123,
            file_name: null,
            mime_type: "image/jpeg",
            file_size: "not a number",
          },
        ],
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/attachment/i);
  });

  it("recipient receives message.new with attachments via WS fan-out", async () => {
    const ch = await createChannel([
      { user_id: "up7a", role: "admin" },
      { user_id: "up7b", role: "member" },
    ]);

    // Connect recipient via WS
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("up7b"),
    );
    await waitForMessage(ws, "connection.established");

    // Sender uploads and sends via REST
    const file = await uploadFile(gateway.httpUrl, ch.id, "up7a", "fanout.jpg");
    expect(
      (await sendFileMessage(gateway.httpUrl, ch.id, "up7a", file)).status,
    ).toBe(201);

    // Recipient should receive message.new with attachments
    // Frame type is "message.new"; message type is in "msg_type"
    const newMsg = await waitForMessage(ws, "message.new");
    expect(newMsg["msg_type"]).toBe("file");
    expect(newMsg["sender_id"]).toBe("up7a");
    const attachments = newMsg["attachments"] as Array<Record<string, unknown>>;
    expect(attachments).toBeDefined();
    expect(attachments.length).toBe(1);
    expect(attachments[0]!["file_name"]).toBe("fanout.jpg");
    expect(attachments[0]!["url"]).toBeTruthy();
    expect(String(attachments[0]!["url"])).toMatch(/X-Amz-Signature/);

    ws.close();
  });
});

describe("Upload grants", () => {
  it("POST /uploads returns valid presigned URL", async () => {
    const ch = await createChannel([{ user_id: "upuser", role: "admin" }]);

    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("upuser"),
      body: await fixtureBody({
        file_name: "report.pdf",
        mime_type: "application/pdf",
        file_size: 204800,
      }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["upload_url"]).toBeTruthy();
    expect(body["storage_key"]).toMatch(
      /^uploads\/apps\/default\/channels\/.+\/files\/.+\.pdf$/,
    );
    expect(body["expires_at"]).toBeTruthy();
  });

  it("rejects oversized files", async () => {
    const ch = await createChannel([{ user_id: "upuser2", role: "admin" }]);

    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("upuser2"),
      body: await fixtureBody({
        file_name: "big.mp4",
        mime_type: "video/mp4",
        file_size: 200 * 1024 * 1024, // 200MB > 100MB limit
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["error"]).toMatch(/exceeds/i);
  });

  it("rejects disallowed extensions", async () => {
    const ch = await createChannel([{ user_id: "upuser3", role: "admin" }]);

    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/uploads`, {
      method: "POST",
      headers: await authHeader("upuser3"),
      body: await fixtureBody({
        file_name: "script.exe",
        mime_type: "application/octet-stream",
        file_size: 1024,
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body["error"]).toMatch(/not allowed/i);
  });
});
