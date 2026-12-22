import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resetDatabase } from "../helpers/database";
import { fixtureBody } from "../helpers/fixture-body";
import {
  startTestGateway,
  testConfig,
  type TestGateway,
} from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import { createObjectStore } from "../helpers/object-store";

// One RustFS under two names, as a deployment has: the address the gateway
// reaches storage at (S3_ENDPOINT) and the one clients do (S3_PUBLIC_ENDPOINT).
const internal = new URL(testConfig().s3Endpoint);
const LOOPBACK_ALIAS: Record<string, string> = {
  localhost: "127.0.0.1",
  "127.0.0.1": "localhost",
};
const publicEndpoint = new URL(internal.href);
publicEndpoint.hostname = LOOPBACK_ALIAS[internal.hostname] ?? "";

const USER = "storage-endpoint-user";
const BODY = "Kithwire storage endpoint fixture";
let gateway: TestGateway;
// A gateway that signs for an origin it cannot reach itself: `.invalid`
// never resolves (RFC 6761), so a HEAD, copy or delete sent to the public
// endpoint fails instead of passing by accident.
let isolated: TestGateway;
const UNREACHABLE = new URL(`http://storage.public.invalid:${internal.port}`);

const headers = async () => ({
  Authorization: `Bearer ${await generateTestJWT(USER)}`,
  "Content-Type": "application/json",
});
const post = async (
  path: string,
  body: Record<string, unknown>,
  to: TestGateway = gateway,
) =>
  fetch(`${to.httpUrl}${path}`, {
    method: "POST",
    headers: await headers(),
    body: await fixtureBody(body),
  });

beforeAll(async () => {
  // The test needs storage on a loopback name it can respell.
  expect(Object.keys(LOOPBACK_ALIAS)).toContain(internal.hostname);
  await resetDatabase();
  gateway = await startTestGateway({
    s3PublicEndpoint: publicEndpoint.origin,
  });
  isolated = await startTestGateway({
    s3PublicEndpoint: UNREACHABLE.origin,
  });
}, 15_000);

afterAll(async () => {
  await gateway?.stop();
  await isolated?.stop();
}, 15_000);

// A client that reaches storage under the public name: the request goes to
// storage's real address and carries the signed Host.
const atPublicName = (
  signed: string,
  method: "PUT" | "GET",
  headers: Record<string, string> = {},
  body?: string,
) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const url = new URL(signed);
    const sent = httpRequest(
      {
        host: internal.hostname,
        port: internal.port,
        method,
        path: `${url.pathname}${url.search}`,
        headers: { ...headers, Host: url.host },
      },
      (response) => {
        const chunks: Array<Buffer> = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", reject);
      },
    );
    sent.on("error", reject);
    sent.end(body);
  });

describe("S3_PUBLIC_ENDPOINT", () => {
  it("signs upload and download URLs for the origin clients use, and storage accepts them there", async () => {
    const channel = (await (
      await post("/channels", {
        type: "storage-endpoint",
        participants: [{ user_id: USER, role: "admin" }],
      })
    ).json()) as { id: string };
    const file = {
      file_name: "note.pdf",
      mime_type: "application/pdf",
      file_size: Buffer.byteLength(BODY),
    };
    const presigned = await post(`/channels/${channel.id}/uploads`, file);
    expect(presigned.status).toBe(201);
    const { upload_url, storage_key } = (await presigned.json()) as {
      upload_url: string;
      storage_key: string;
    };
    expect(new URL(upload_url).origin).toBe(publicEndpoint.origin);

    // The same URL at the gateway's own address: the signature covers Host.
    const respelled = new URL(upload_url);
    respelled.hostname = internal.hostname;
    const put = {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
    };
    const refused = await fetch(respelled, { ...put, body: BODY });
    expect(refused.status).toBe(403);
    await refused.arrayBuffer();

    const stored = await fetch(upload_url, { ...put, body: BODY });
    expect(stored.status).toBe(200);
    await stored.arrayBuffer();

    const sent = await post(`/channels/${channel.id}/messages`, {
      type: "file",
      content: file.file_name,
      client_msg_id: crypto.randomUUID(),
      attachments: [{ storage_key, ...file }],
    });
    expect(sent.status).toBe(201);
    const { attachments } = (await sent.json()) as {
      attachments: Array<{ url: string }>;
    };
    const downloadUrl = attachments[0]!.url;
    expect(new URL(downloadUrl).origin).toBe(publicEndpoint.origin);
    const downloaded = await fetch(downloadUrl);
    expect(downloaded.status).toBe(200);
    expect(await downloaded.text()).toBe(BODY);
  });

  it("sends HEAD, copy and delete to S3_ENDPOINT even when the public origin is unreachable from the gateway", async () => {
    const objects = createObjectStore();
    try {
      const channel = (await (
        await post(
          "/channels",
          {
            type: "storage-endpoint",
            participants: [{ user_id: USER, role: "admin" }],
          },
          isolated,
        )
      ).json()) as { id: string };
      const file = {
        file_name: "isolated.pdf",
        mime_type: "application/pdf",
        file_size: Buffer.byteLength(BODY),
      };
      const presigned = await post(
        `/channels/${channel.id}/uploads`,
        file,
        isolated,
      );
      expect(presigned.status).toBe(201);
      const { upload_url, storage_key } = (await presigned.json()) as {
        upload_url: string;
        storage_key: string;
      };
      expect(new URL(upload_url).origin).toBe(UNREACHABLE.origin);
      const put = await atPublicName(
        upload_url,
        "PUT",
        { "Content-Type": "application/pdf" },
        BODY,
      );
      expect(put.status).toBe(200);

      // The gateway HEADs the upload, copies it under `apps/` and deletes
      // the upload: none of that can reach storage.public.invalid.
      const sent = await post(
        `/channels/${channel.id}/messages`,
        {
          type: "file",
          content: file.file_name,
          client_msg_id: crypto.randomUUID(),
          attachments: [{ storage_key, ...file }],
        },
        isolated,
      );
      expect(sent.status).toBe(201);
      const { attachments } = (await sent.json()) as {
        attachments: Array<{ url: string; storage_key: string }>;
      };
      const attachment = attachments[0]!;
      expect(attachment.storage_key).toMatch(/^apps\//);
      expect(await objects.size(attachment.storage_key)).toBe(
        Buffer.byteLength(BODY),
      );
      expect(new URL(attachment.url).origin).toBe(UNREACHABLE.origin);
      const downloaded = await atPublicName(attachment.url, "GET");
      expect(downloaded).toEqual({ status: 200, body: BODY });
      await vi.waitFor(
        async () => expect(await objects.size(storage_key)).toBeUndefined(),
        { timeout: 5_000 },
      );
    } finally {
      objects.close();
    }
  });
});
