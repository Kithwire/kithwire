import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "../helpers/database";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import { createObjectStore } from "../helpers/object-store";
import { MAX_UPLOAD_COPIES } from "../../src/db/upload-reservation-queries";
import { createChannel } from "../helpers/rest-channels";
import {
  authorization,
  type Caller,
  putUpload,
  requestUpload,
  reserveUpload,
  sendFileMessage,
  uploadFile,
} from "../helpers/uploads";

// A file message consumes the reservation its upload was presigned under, and
// only once storage holds the object: real Postgres, real RustFS, real PUTs.

let gateway: TestGateway;
const pool = createFixturePool();
const store = createObjectStore();

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool.end();
  store.close();
}, 15000);

const channelOf = async (...users: string[]) =>
  (
    await createChannel(
      gateway.httpUrl,
      users.map((user_id) => ({ user_id, role: "member" })),
    )
  ).id;

const reservationOf = async (storageKey: string) =>
  (
    await pool.query(
      `SELECT application_id, user_id, file_size, mime_type, consumed_at
       FROM upload_reservations WHERE storage_key = $1`,
      [storageKey],
    )
  ).rows[0] as
    | {
        application_id: string;
        user_id: string;
        file_size: string;
        mime_type: string;
        consumed_at: Date | null;
      }
    | undefined;

const count = async (query: string, value: string) =>
  (await pool.query(query, [value])).rows[0].total as number;

const messagesIn = (channelId: string) =>
  count(
    "SELECT count(*)::int AS total FROM messages WHERE channel_id = $1",
    channelId,
  );

const attachmentsIn = (channelId: string) =>
  count(
    `SELECT count(*)::int AS total FROM attachments
     JOIN messages ON messages.id = attachments.message_id
     WHERE messages.channel_id = $1`,
    channelId,
  );

// The keys storage holds for the channel's attachments.
const attachmentObjects = (channelId: string) =>
  store.keys(`apps/default/channels/${channelId}/files/`);

// The message was refused with `status` and `error`, and nothing of it
// stays: the channel holds the `kept` messages it held, one attachment each.
async function expectRefused(
  response: Response,
  status: number,
  error: string,
  channelId: string,
  kept = 0,
) {
  expect({ status: response.status, body: await response.json() }).toEqual({
    status,
    body: { error },
  });
  expect(await messagesIn(channelId)).toBe(kept);
  expect(await attachmentsIn(channelId)).toBe(kept);
  expect(await attachmentObjects(channelId)).toHaveLength(kept);
}

describe("a file message and its upload", () => {
  it("stores the reserved size and type and serves the uploaded bytes, whatever the message claims", async () => {
    const channel = await channelOf("fin-ok");
    const file = await uploadFile(
      gateway.httpUrl,
      channel,
      "fin-ok",
      "report.pdf",
      "nine byte",
    );

    const sent = await sendFileMessage(gateway.httpUrl, channel, "fin-ok", {
      storage_key: file.storage_key,
      file_name: "Quarterly report.pdf",
      mime_type: "text/html",
    });

    expect(sent.status).toBe(201);
    const [attachment] = (
      (await sent.json()) as {
        attachments: Array<
          Record<string, unknown> & { url: string; storage_key: string }
        >;
      }
    ).attachments;
    expect(attachment).toMatchObject({
      file_name: "Quarterly report.pdf",
      mime_type: "application/pdf",
      file_size: 9,
    });
    // The attachment is a copy only the gateway writes; the object the
    // upload URL wrote is gone.
    expect(file.storage_key).toMatch(
      new RegExp(`^uploads/apps/default/channels/${channel}/files/`),
    );
    expect(await attachmentObjects(channel)).toEqual([attachment!.storage_key]);
    expect(await store.size(file.storage_key)).toBeUndefined();
    const download = await fetch(attachment!.url);
    expect(await download.text()).toBe("nine byte");
    expect(download.headers.get("content-type")).toBe("application/pdf");
    expect((await reservationOf(file.storage_key))?.consumed_at).toBeInstanceOf(
      Date,
    );
  });

  it("refuses a message whose file was never uploaded, stores nothing, and accepts it once the file is there", async () => {
    const channel = await channelOf("fin-noput");
    const upload = await reserveUpload(
      gateway.httpUrl,
      channel,
      "fin-noput",
      "photo.png",
      5,
    );

    await expectRefused(
      await sendFileMessage(gateway.httpUrl, channel, "fin-noput", upload),
      409,
      "Upload has no stored file",
      channel,
    );
    expect((await reservationOf(upload.storage_key))?.consumed_at).toBeNull();

    expect((await putUpload(upload, "12345")).ok).toBe(true);
    const sent = await sendFileMessage(
      gateway.httpUrl,
      channel,
      "fin-noput",
      upload,
    );
    expect(sent.status).toBe(201);
  });

  it("has storage refuse a PUT of another size, and refuses the message", async () => {
    const channel = await channelOf("fin-size");
    const upload = await reserveUpload(
      gateway.httpUrl,
      channel,
      "fin-size",
      "tiny.pdf",
      5,
    );

    const oversized = await putUpload(upload, "far more than five bytes");
    expect(oversized.status).toBe(403);
    expect(await store.size(upload.storage_key)).toBeUndefined();

    await expectRefused(
      await sendFileMessage(gateway.httpUrl, channel, "fin-size", upload),
      409,
      "Upload has no stored file",
      channel,
    );
  });

  it("refuses a stored object that is not the size the upload was reserved for", async () => {
    const channel = await channelOf("fin-swapped");
    const upload = await reserveUpload(
      gateway.httpUrl,
      channel,
      "fin-swapped",
      "tiny.pdf",
      5,
    );
    // No presigned URL allows this object: it is written past the signature.
    await store.put(upload.storage_key, "nine byte");

    await expectRefused(
      await sendFileMessage(gateway.httpUrl, channel, "fin-swapped", upload),
      409,
      "Stored file does not match its upload's size",
      channel,
    );
  });

  it("attaches an upload to one message only", async () => {
    const channel = await channelOf("fin-twice");
    const file = await uploadFile(
      gateway.httpUrl,
      channel,
      "fin-twice",
      "once.pdf",
    );
    expect(
      (await sendFileMessage(gateway.httpUrl, channel, "fin-twice", file))
        .status,
    ).toBe(201);

    const again = await sendFileMessage(
      gateway.httpUrl,
      channel,
      "fin-twice",
      file,
    );

    expect({ status: again.status, body: await again.json() }).toEqual({
      status: 409,
      body: { error: "Upload is already attached to a message" },
    });
    expect(await messagesIn(channel)).toBe(1);
    expect(await attachmentsIn(channel)).toBe(1);
  });

  it("answers a retried file message with the message its first attempt stored", async () => {
    const channel = await channelOf("fin-retry");
    const file = await uploadFile(
      gateway.httpUrl,
      channel,
      "fin-retry",
      "retry.pdf",
    );
    const clientMsgId = randomUUID();
    const first = await sendFileMessage(
      gateway.httpUrl,
      channel,
      "fin-retry",
      file,
      clientMsgId,
    );
    const stored = (await first.json()) as { id: number; created_at: string };

    const retry = await sendFileMessage(
      gateway.httpUrl,
      channel,
      "fin-retry",
      file,
      clientMsgId,
    );

    expect({ status: retry.status, body: await retry.json() }).toEqual({
      status: 409,
      body: {
        error: "Duplicate message",
        id: stored.id,
        created_at: stored.created_at,
      },
    });
    expect(await messagesIn(channel)).toBe(1);
  });

  it("answers another member's upload exactly as one nobody reserved, and leaves it to its owner", async () => {
    const channel = await channelOf("fin-owner", "fin-other");
    const file = await uploadFile(
      gateway.httpUrl,
      channel,
      "fin-owner",
      "mine.pdf",
    );
    const answerTo = async (storageKey: string) => {
      const response = await sendFileMessage(
        gateway.httpUrl,
        channel,
        "fin-other",
        { storage_key: storageKey, file_name: "mine.pdf" },
      );
      return { status: response.status, body: await response.json() };
    };

    const nobodys = await answerTo(
      file.storage_key.replace(/[^/]+\.pdf$/, `${randomUUID()}.pdf`),
    );

    expect(nobodys).toEqual({
      status: 404,
      body: { error: "Upload not found" },
    });
    expect(await answerTo(file.storage_key)).toEqual(nobodys);
    expect(await messagesIn(channel)).toBe(0);
    expect(
      (await sendFileMessage(gateway.httpUrl, channel, "fin-owner", file))
        .status,
    ).toBe(201);
  });

  it("refuses an upload reserved for another channel", async () => {
    const source = await channelOf("fin-cross");
    const target = await channelOf("fin-cross");
    const file = await uploadFile(
      gateway.httpUrl,
      source,
      "fin-cross",
      "bound.pdf",
    );

    await expectRefused(
      await sendFileMessage(gateway.httpUrl, target, "fin-cross", file),
      400,
      "Attachment key must belong to this application and channel",
      target,
    );
    expect((await reservationOf(file.storage_key))?.consumed_at).toBeNull();
  });

  it("refuses a key nothing was reserved under, even when storage holds an object there", async () => {
    const channel = await channelOf("fin-unknown");
    const forged = `uploads/apps/default/channels/${channel}/files/${randomUUID()}.pdf`;
    await store.put(forged, "12345");

    await expectRefused(
      await sendFileMessage(gateway.httpUrl, channel, "fin-unknown", {
        storage_key: forged,
        file_name: "forged.pdf",
        file_size: 5,
      }),
      404,
      "Upload not found",
      channel,
    );
  });

  it("refuses a declared size or a name of another type than the upload's", async () => {
    const channel = await channelOf("fin-claims");
    const file = await uploadFile(
      gateway.httpUrl,
      channel,
      "fin-claims",
      "claims.pdf",
    );

    await expectRefused(
      await sendFileMessage(gateway.httpUrl, channel, "fin-claims", {
        ...file,
        file_size: file.file_size + 1,
      }),
      400,
      "Attachment size does not match its upload",
      channel,
    );
    await expectRefused(
      await sendFileMessage(gateway.httpUrl, channel, "fin-claims", {
        storage_key: file.storage_key,
        file_name: "claims.png",
      }),
      400,
      "Attachment name does not match its upload's file type",
      channel,
    );
    expect((await reservationOf(file.storage_key))?.consumed_at).toBeNull();
  });

  it("refuses an upload whose reservation has expired", async () => {
    const channel = await channelOf("fin-expired");
    const file = await uploadFile(
      gateway.httpUrl,
      channel,
      "fin-expired",
      "late.pdf",
    );
    await pool.query(
      "UPDATE upload_reservations SET expires_at = NOW() - INTERVAL '1 second' WHERE storage_key = $1",
      [file.storage_key],
    );

    await expectRefused(
      await sendFileMessage(gateway.httpUrl, channel, "fin-expired", file),
      409,
      "Upload has expired",
      channel,
    );
  });

  it("keeps serving the bytes a message attached after its upload URL is written again", async () => {
    const channel = await channelOf("fin-rewrite");
    const upload = await reserveUpload(
      gateway.httpUrl,
      channel,
      "fin-rewrite",
      "contract.pdf",
      5,
    );
    expect((await putUpload(upload, "first")).ok).toBe(true);
    const sent = await sendFileMessage(
      gateway.httpUrl,
      channel,
      "fin-rewrite",
      upload,
    );
    expect(sent.status).toBe(201);
    const [attachment] = (
      (await sent.json()) as { attachments: Array<{ url: string }> }
    ).attachments;

    // The presigned PUT is still inside its hour, and storage accepts it.
    expect((await putUpload(upload, "other")).ok).toBe(true);

    expect(await (await fetch(attachment!.url)).text()).toBe("first");
    const history = await fetch(
      `${gateway.httpUrl}/channels/${channel}/messages`,
      { headers: await authorization("fin-rewrite") },
    );
    const [message] = (
      (await history.json()) as {
        messages: Array<{ attachments: Array<{ url: string }> }>;
      }
    ).messages;
    expect(
      await (await fetch(String(message?.attachments[0]?.url))).text(),
    ).toBe("first");
    // What was written again attaches to nothing.
    await expectRefused(
      await sendFileMessage(gateway.httpUrl, channel, "fin-rewrite", upload),
      409,
      "Upload is already attached to a message",
      channel,
      1,
    );
  });

  it("reserves, stores and attaches an upload under the uppercase spelling of the channel id", async () => {
    const lowercase = await channelOf("fin-upper");
    const channel = lowercase.toUpperCase();
    const upload = await reserveUpload(
      gateway.httpUrl,
      channel,
      "fin-upper",
      "upper.pdf",
      5,
    );
    expect(upload.storage_key).toMatch(
      new RegExp(`^uploads/apps/default/channels/${lowercase}/files/`),
    );
    expect((await putUpload(upload, "12345")).ok).toBe(true);

    const sent = await sendFileMessage(
      gateway.httpUrl,
      channel,
      "fin-upper",
      upload,
    );

    expect(sent.status).toBe(201);
    const [attachment] = (
      (await sent.json()) as { attachments: Array<{ url: string }> }
    ).attachments;
    expect(await (await fetch(attachment!.url)).text()).toBe("12345");
    // The same upload under the other spelling is the same upload.
    expect(
      (await sendFileMessage(gateway.httpUrl, lowercase, "fin-upper", upload))
        .status,
    ).toBe(409);
  });

  it("stores exactly one message when several race to attach one upload, and keeps one object", async () => {
    const channel = await channelOf("fin-race");
    const file = await uploadFile(
      gateway.httpUrl,
      channel,
      "fin-race",
      "race.pdf",
      "raced",
    );
    const token = { token: await generateTestJWT("fin-race") };

    const answers = await Promise.all(
      Array.from({ length: MAX_UPLOAD_COPIES }, async () => {
        const response = await sendFileMessage(
          gateway.httpUrl,
          channel,
          token,
          file,
        );
        return {
          status: response.status,
          body: (await response.json()) as {
            attachments?: Array<{ storage_key: string; url: string }>;
          },
        };
      }),
    );

    const stored = answers.filter((answer) => answer.status === 201);
    expect(stored).toHaveLength(1);
    expect(answers.filter((answer) => answer.status !== 201)).toEqual(
      Array.from({ length: MAX_UPLOAD_COPIES - 1 }, () => ({
        status: 409,
        body: { error: "Upload is already attached to a message" },
      })),
    );
    expect(await messagesIn(channel)).toBe(1);
    expect(await attachmentsIn(channel)).toBe(1);
    // Every message that lost made a copy too: none of them stays.
    const [attachment] = stored[0]?.body.attachments ?? [];
    expect(await attachmentObjects(channel)).toEqual([attachment?.storage_key]);
    expect(await (await fetch(String(attachment?.url))).text()).toBe("raced");
  });

  it("answers every concurrent retry of one file message with the one stored message", async () => {
    const channel = await channelOf("fin-retries");
    const file = await uploadFile(
      gateway.httpUrl,
      channel,
      "fin-retries",
      "retries.pdf",
    );
    const token = { token: await generateTestJWT("fin-retries") };
    const clientMsgId = randomUUID();

    const answers = await Promise.all(
      Array.from({ length: MAX_UPLOAD_COPIES }, async () => {
        const response = await sendFileMessage(
          gateway.httpUrl,
          channel,
          token,
          file,
          clientMsgId,
        );
        return {
          status: response.status,
          id: ((await response.json()) as { id?: number }).id,
        };
      }),
    );

    const stored = answers.find((answer) => answer.status === 201);
    expect(stored?.id).toEqual(expect.any(Number));
    expect(answers.filter((answer) => answer.status === 409)).toEqual(
      Array.from({ length: MAX_UPLOAD_COPIES - 1 }, () => ({
        status: 409,
        id: stored?.id,
      })),
    );
    expect(await messagesIn(channel)).toBe(1);
  });
});

describe("upload budgets", () => {
  let limited: TestGateway;

  beforeAll(async () => {
    limited = await startTestGateway({
      uploadPendingMaxPerUser: 2,
      uploadPendingMaxBytesPerUser: 100,
    });
  }, 15000);

  afterAll(async () => {
    await limited?.stop();
  }, 15000);

  const reserve = async (
    channel: string,
    caller: Caller,
    fileName: string,
    size: number,
  ) => {
    const response = await requestUpload(
      limited.httpUrl,
      channel,
      caller,
      fileName,
      size,
    );
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };

  it("refuses a third pending upload with 429 and admits one again once a message consumes one", async () => {
    const channel = await channelOf("budget-count");
    const first = await reserveUpload(
      limited.httpUrl,
      channel,
      "budget-count",
      "a.pdf",
      5,
    );
    expect((await reserve(channel, "budget-count", "b.pdf", 5)).status).toBe(
      201,
    );

    expect(await reserve(channel, "budget-count", "c.pdf", 5)).toEqual({
      status: 429,
      body: { error: "Too many uploads are waiting for a message" },
    });

    expect((await putUpload(first, "12345")).ok).toBe(true);
    expect(
      (await sendFileMessage(limited.httpUrl, channel, "budget-count", first))
        .status,
    ).toBe(201);
    expect((await reserve(channel, "budget-count", "c.pdf", 5)).status).toBe(
      201,
    );
  });

  it("refuses an upload that would take the user's pending bytes past the budget", async () => {
    const channel = await channelOf("budget-bytes");
    expect((await reserve(channel, "budget-bytes", "a.pdf", 60)).status).toBe(
      201,
    );

    expect(await reserve(channel, "budget-bytes", "b.pdf", 41)).toEqual({
      status: 429,
      body: { error: "Uploads waiting for a message exceed the size limit" },
    });
    expect((await reserve(channel, "budget-bytes", "b.pdf", 40)).status).toBe(
      201,
    );
  });

  it("counts concurrent reservations of one user one after another", async () => {
    const channel = await channelOf("budget-burst");
    const token = { token: await generateTestJWT("budget-burst") };

    const statuses = await Promise.all(
      Array.from(
        { length: 6 },
        async () => (await reserve(channel, token, "burst.pdf", 5)).status,
      ),
    );

    expect(statuses.sort()).toEqual([201, 201, 429, 429, 429, 429]);
  });

  it("keeps the budget and the uploads of the same user id in another Application apart", async () => {
    await pool.query(
      `INSERT INTO applications (id, name, policy)
       SELECT 'uploads-other', 'Uploads other', policy FROM applications WHERE id = 'default'`,
    );
    const channel = await channelOf("tenant-user");
    const other = {
      token: await generateTestJWT("tenant-user", "uploads-other"),
    };
    const created = await fetch(`${limited.httpUrl}/channels`, {
      method: "POST",
      headers: await authorization(other),
      body: JSON.stringify({
        type: "test",
        participants: [{ user_id: "tenant-user", role: "member" }],
      }),
    });
    const otherChannel = ((await created.json()) as { id: string }).id;
    const file = await uploadFile(
      limited.httpUrl,
      channel,
      "tenant-user",
      "ours.pdf",
    );
    expect((await reserve(channel, "tenant-user", "full.pdf", 5)).status).toBe(
      201,
    );
    expect((await reserve(channel, "tenant-user", "over.pdf", 5)).status).toBe(
      429,
    );

    // The other Application's user of the same id has its own budget, cannot
    // attach this Application's upload, and finds no such Channel.
    const theirs = await reserve(otherChannel, other, "theirs.pdf", 5);
    expect(theirs.status).toBe(201);
    expect(theirs.body["storage_key"]).toMatch(
      /^uploads\/apps\/uploads-other\//,
    );
    await expectRefused(
      await sendFileMessage(limited.httpUrl, otherChannel, other, file),
      400,
      "Attachment key must belong to this application and channel",
      otherChannel,
    );
    expect(
      (await sendFileMessage(limited.httpUrl, channel, other, file)).status,
    ).toBe(404);
    expect(await reservationOf(file.storage_key)).toMatchObject({
      application_id: "default",
      user_id: "tenant-user",
      consumed_at: null,
    });
  });
});
