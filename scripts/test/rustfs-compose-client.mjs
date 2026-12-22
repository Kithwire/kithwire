// What a deployment does through its gateway, run inside the gateway
// container of deploy/docker-compose.yml (scripts/test/rustfs-container.sh):
// the gateway's Postgres role and storage credential and what each is limited
// to, then a session, a WebSocket send and its delivery, an upload and its
// file message, a search, and an Operator signing in to the Admin API.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import pg from "pg";
import WebSocket from "ws";

const origin = "http://127.0.0.1:3100";
async function request(method, path, body, headers = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok)
    throw new Error(
      `Compose fixture ${method} ${path}: HTTP ${response.status}`,
    );
  return response.status === 204 ? undefined : response.json();
}

// Ready, not merely alive: both pools answer and every LISTEN lane is up.
async function waitForGateway() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      assert.deepEqual(await request("GET", "/ready"), { status: "ready" });
      assert.deepEqual(await request("GET", "/health"), { status: "ok" });
      console.log("Deployed gateway is alive and ready.");
      return;
    } catch {}
    await sleep(250);
  }
  throw new Error("Deployed gateway did not become ready");
}

// The gateway's own database session: a role that holds no attribute, owns
// nothing and cannot change the schema (packages/gateway/scripts/gateway-role.ts).
async function verifyDatabaseRole() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT current_user AS role,
              rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS privileged,
              (SELECT count(*)::int FROM pg_class WHERE relowner = pg_roles.oid) AS owned
       FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual(rows, [
      { role: "kithwire_gateway", privileged: false, owned: 0 },
    ]);
    for (const statement of [
      "CREATE TABLE compose_fixture_escape (id int)",
      "ALTER TABLE messages ADD COLUMN escape int",
      "ALTER TABLE messages DISABLE TRIGGER ALL",
      "TRUNCATE messages",
      "DROP TABLE messages",
      "DELETE FROM schema_migrations",
    ])
      await assert.rejects(client.query(statement), { code: "42501" });
    console.log(
      "Deployed gateway connects as kithwire_gateway, which cannot change the schema.",
    );
  } finally {
    await client.end();
  }
}

// The key `kithwire apikey:create` printed in the gateway container.
function backend(method, suffix, body) {
  const apiKey = process.env.KITHWIRE_COMPOSE_API_KEY;
  assert.match(
    apiKey ?? "",
    /^kithwire_sk_/,
    "kithwire apikey:create printed a key",
  );
  return request(method, `/admin/v1/applications/demo${suffix}`, body, {
    Authorization: `Bearer ${apiKey}`,
  });
}

export function issueComposeSession(call, userId, now = Date.now()) {
  return call("POST", `/users/${userId}/session-tokens`, {
    expires_at: now + 60_000,
  });
}

async function sessionFixture(nickname) {
  const userId = `fixture-${randomUUID()}`;
  await backend("PUT", `/users/${userId}`, { nickname });
  const session = await issueComposeSession(backend, userId);
  return {
    userId,
    headers: { Authorization: `Bearer ${session.token}` },
    token: session.token,
    revoke: () => backend("DELETE", `/sessions/${session.session_id}`),
  };
}

// A WebSocket as the SDKs open it: the session in the subprotocol header.
function connect(token) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${origin.replace("http", "ws")}/ws`, [
      "kithwire",
      `kithwire-token.${token}`,
    ]);
    const frames = [];
    let arrived = () => {};
    socket.on("message", (data) => {
      frames.push(JSON.parse(data.toString()));
      arrived();
    });
    socket.on("error", reject);
    async function next(type) {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const index = frames.findIndex((frame) => frame.type === type);
        if (index >= 0) return frames.splice(index, 1)[0];
        if (Date.now() > deadline)
          throw new Error(`Compose fixture: no ${type} frame within 10 s`);
        await Promise.race([
          new Promise((wake) => {
            arrived = wake;
          }),
          sleep(250),
        ]);
      }
    }
    socket.on("open", () =>
      resolve({
        send: (frame) => socket.send(JSON.stringify(frame)),
        next,
        close: () => socket.terminate(),
      }),
    );
  });
}

// Presign, PUT to the URL as a client would, post the file message.
async function sendFile(channelId, sender) {
  const body = `Kithwire compose fixture ${randomUUID()}`;
  const file = {
    file_name: "note.pdf",
    mime_type: "application/pdf",
    file_size: Buffer.byteLength(body),
  };
  const { upload_url, storage_key } = await request(
    "POST",
    `/channels/${channelId}/uploads`,
    file,
    sender.headers,
  );
  assert.equal(new URL(upload_url).origin, process.env.S3_PUBLIC_ENDPOINT);
  const stored = await fetch(upload_url, {
    method: "PUT",
    headers: { "Content-Type": file.mime_type },
    body,
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(stored.status, 200);
  assert.match(storage_key, /^uploads\//);
  const sent = await request(
    "POST",
    `/channels/${channelId}/messages`,
    {
      type: "file",
      content: file.file_name,
      client_msg_id: randomUUID(),
      attachments: [{ storage_key, ...file }],
    },
    sender.headers,
  );
  // The gateway copied the upload under `apps/` with its own credential.
  assert.match(sent.attachments[0].storage_key, /^apps\//);
  return body;
}

// Two Users, one Channel: a message sent on one socket reaches the other, a
// file message carries a URL that serves the uploaded bytes, and search finds
// the text. Answers the Channel's id.
async function verifyMessaging() {
  const alice = await sessionFixture("Compose Alice");
  const bob = await sessionFixture("Compose Bob");
  const sockets = [];
  try {
    const channel = await backend("POST", "/channels", {
      type: "group",
      participants: [alice, bob].map(({ userId }) => ({
        user_id: userId,
        role: "member",
      })),
    });
    const read = await request(
      "GET",
      `/channels/${channel.id}`,
      undefined,
      alice.headers,
    );
    assert.equal(read.id, channel.id);
    console.log("Deployed gateway authenticated database route passed.");

    for (const identity of [alice, bob]) {
      const socket = await connect(identity.token);
      sockets.push(socket);
      await socket.next("connection.established");
    }
    const [sender, receiver] = sockets;
    const word = `quokka${randomUUID().replaceAll("-", "")}`;
    sender.send({
      type: "message.send",
      ref: "compose-fixture",
      channel_id: channel.id,
      msg_type: "text",
      content: `compose fixture ${word}`,
      client_msg_id: randomUUID(),
    });
    const ack = await sender.next("message.ack");
    const delivered = await receiver.next("message.new");
    assert.equal(delivered.id, ack.id);
    assert.equal(delivered.sender_id, alice.userId);
    assert.equal(delivered.content, `compose fixture ${word}`);
    console.log("Deployed gateway delivered a WebSocket message to a member.");

    const body = await sendFile(channel.id, alice);
    const fileMessage = await receiver.next("message.new");
    const download = await fetch(fileMessage.attachments[0].url, {
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(await download.text(), body);
    console.log(
      "Deployed gateway presigned an upload and delivered its file message.",
    );

    const found = await request(
      "GET",
      `/channels/${channel.id}/messages/search?q=${word}`,
      undefined,
      bob.headers,
    );
    assert.deepEqual(
      found.messages.map(({ id }) => id),
      [ack.id],
    );
    console.log("Deployed gateway search found the message.");
    return channel.id;
  } finally {
    for (const socket of sockets) socket.close();
    await alice.revoke();
    await bob.revoke();
  }
}

// The owner opens the link `kithwire operator:reset-password` printed, sets a
// password, signs in and lists the Application's Channels.
async function verifyOperator(channelId) {
  const link = new URL(process.env.KITHWIRE_COMPOSE_SET_PASSWORD_LINK);
  assert.equal(link.search, "");
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  const headers = { Origin: link.origin };
  const password = randomUUID();
  await request(
    "POST",
    "/api/auth/reset-password",
    { token, newPassword: password },
    headers,
  );
  const signedIn = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ email: process.env.KITHWIRE_OWNER_EMAIL, password }),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(signedIn.status, 200);
  await signedIn.arrayBuffer();
  const Cookie = signedIn.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
  const listed = await request(
    "GET",
    "/admin/v1/applications/demo/channels",
    undefined,
    { ...headers, Cookie },
  );
  assert.ok(listed.items.some(({ id }) => id === channelId));
  console.log(
    "Deployed gateway signed the owner in and listed Channels in the Admin API.",
  );
}

// The image carries the Console's export; the gateway serves it.
async function verifyConsole() {
  const response = await fetch(`${origin}/console/`, {
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(
    response.headers.get("content-security-policy") ?? "",
    /script-src/,
  );
  await response.arrayBuffer();
  console.log("Deployed gateway serves the Console export.");
}

const statusOf = (operation, status) =>
  assert.rejects(operation, (error) => {
    assert.equal(error.$metadata?.httpStatusCode, status);
    return true;
  });
const refused = (operation) => statusOf(operation, 403);

// A browser's preflight for a presigned PUT under `uploads/`, from an origin
// CORS_ORIGINS lists, at the endpoint clients use.
async function verifyUploadCors(Bucket) {
  const allowed = process.env.CORS_ORIGINS.split(",")[0];
  const preflight = await fetch(
    `${process.env.S3_PUBLIC_ENDPOINT}/${Bucket}/uploads/${randomUUID()}.pdf`,
    {
      method: "OPTIONS",
      headers: {
        Origin: allowed,
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "content-type",
      },
      signal: AbortSignal.timeout(5_000),
    },
  );
  // RustFS answers a preflight 200 or 204; any 2xx admits the PUT.
  assert.ok(preflight.ok, `CORS preflight: HTTP ${preflight.status}`);
  assert.equal(preflight.headers.get("access-control-allow-origin"), allowed);
  assert.match(
    preflight.headers.get("access-control-allow-methods") ?? "",
    /\bPUT\b/,
  );
  await preflight.arrayBuffer();
  console.log("Storage allows a browser PUT under uploads/ from CORS_ORIGINS.");
}

// With the gateway's own credential, at the address the gateway itself uses
// (S3_ENDPOINT): what the gateway does to finalize an upload (HEAD, a
// conditional server-side copy from `uploads/` to `apps/`, a bulk delete),
// under those two prefixes only, and nothing outside its bucket.
async function verifyStorage() {
  const storage = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: "us-east-1",
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 1,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY,
      secretAccessKey: process.env.S3_SECRET_KEY,
    },
  });
  const Bucket = process.env.S3_BUCKET;
  const name = `fixture-${randomUUID()}`;
  const uploaded = { Bucket, Key: `uploads/${name}` };
  const final = { Bucket, Key: `apps/${name}` };
  const body = "Kithwire container fixture";
  try {
    await storage.send(new HeadBucketCommand({ Bucket }));
    // A missing key reads as 404, not 403: the policy lists the bucket.
    await statusOf(storage.send(new HeadObjectCommand(uploaded)), 404);
    const put = await storage.send(
      new PutObjectCommand({ ...uploaded, Body: body }),
    );
    const head = await storage.send(new HeadObjectCommand(uploaded));
    assert.equal(head.ContentLength, body.length);
    assert.equal(head.ETag, put.ETag);
    await storage.send(
      new CopyObjectCommand({
        ...final,
        CopySource: `${Bucket}/${uploaded.Key}`,
        CopySourceIfMatch: head.ETag,
      }),
    );
    const result = await storage.send(new GetObjectCommand(final));
    assert.equal(await result.Body.transformToString(), body);
    // Written again after the HEAD: the copy's condition no longer holds.
    await storage.send(
      new PutObjectCommand({ ...uploaded, Body: `${body}, again` }),
    );
    await statusOf(
      storage.send(
        new CopyObjectCommand({
          Bucket,
          Key: `apps/${name}-stale`,
          CopySource: `${Bucket}/${uploaded.Key}`,
          CopySourceIfMatch: head.ETag,
        }),
      ),
      412,
    );
    console.log(
      "Deployed gateway credential: missing-key HEAD 404, conditional copy uploads/ to apps/, stale ETag 412.",
    );
    await refused(
      storage.send(
        new PutObjectCommand({ Bucket, Key: `elsewhere/${name}`, Body: body }),
      ),
    );
    await refused(
      storage.send(
        new CreateBucketCommand({ Bucket: `fixture-${randomUUID()}` }),
      ),
    );
    await refused(
      storage.send(
        new PutObjectCommand({
          Bucket: "fixture-another-bucket",
          Key: name,
          Body: "refused",
        }),
      ),
    );
    const { Buckets } = await storage.send(new ListBucketsCommand({}));
    assert.deepEqual(
      Buckets.map((bucket) => bucket.Name),
      [Bucket],
    );
    console.log(
      "Deployed gateway credential is limited to uploads/ and apps/ of its bucket.",
    );
    await verifyUploadCors(Bucket);
  } finally {
    const removed = await storage.send(
      new DeleteObjectsCommand({
        Bucket,
        Delete: { Objects: [{ Key: uploaded.Key }, { Key: final.Key }] },
      }),
    );
    assert.deepEqual(removed.Errors ?? [], []);
    for (const { Key } of [uploaded, final]) {
      const left = await storage.send(
        new ListObjectsV2Command({ Bucket, Prefix: Key }),
      );
      assert.equal(left.KeyCount, 0);
    }
    console.log("Deployed gateway credential bulk delete passed.");
    storage.destroy();
  }
}

if (process.env.KITHWIRE_COMPOSE_FIXTURE_RUN === "1") {
  await waitForGateway();
  await verifyDatabaseRole();
  const channelId = await verifyMessaging();
  await verifyOperator(channelId);
  await verifyConsole();
  await verifyStorage();
}
