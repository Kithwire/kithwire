import { describe, expect, it } from "vitest";
import {
  createAttachmentUrls,
  isUsableAttachmentUrl,
} from "../attachments/attachment-urls";
import { fileTypeLabel, formatFileSize } from "../attachments/file-labels";
import type { GetMessagesParams, Message } from "../types/message";

const SIGNED_AT = Date.parse("2026-01-01T00:00:00Z");
const signed = (expiresSeconds: number) =>
  `https://rustfs.local/bucket/a.png?X-Amz-Date=20260101T000000Z&X-Amz-Expires=${expiresSeconds}`;

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 7,
    channelId: "ch-1",
    senderId: "user-1",
    type: "file",
    content: "",
    metadata: {},
    clientMsgId: "c-7",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
    attachments: [
      {
        id: 1,
        storageKey: "k",
        fileName: "a.png",
        mimeType: "image/png",
        fileSize: 10,
        url: signed(600),
      },
    ],
    ...overrides,
  };
}

/** A gateway that answers each page request with the next message in `pages`. */
function fakeGateway(pages: Array<Message | undefined>) {
  const requests: GetMessagesParams[] = [];
  return {
    requests,
    client: {
      getMessages: async (_channelId: string, params?: GetMessagesParams) => {
        requests.push(params ?? {});
        const next = pages.shift();
        return { messages: next ? [next] : [], hasMore: false };
      },
    },
  };
}

describe("isUsableAttachmentUrl", () => {
  it("accepts an unsigned https URL", () => {
    expect(isUsableAttachmentUrl("https://cdn.example/a.png", SIGNED_AT)).toBe(
      true,
    );
  });

  it("accepts a presigned URL until five seconds before it expires", () => {
    expect(isUsableAttachmentUrl(signed(60), SIGNED_AT + 54_000)).toBe(true);
    expect(isUsableAttachmentUrl(signed(60), SIGNED_AT + 55_000)).toBe(false);
  });

  it.each([
    undefined,
    "",
    "javascript:alert(1)",
    "https://a.example\\@b.example/x.png",
    "https://rustfs.local/a.png?X-Amz-Date=garbage&X-Amz-Expires=60",
  ])("refuses %s", (value) => {
    expect(isUsableAttachmentUrl(value, SIGNED_AT)).toBe(false);
  });
});

describe("createAttachmentUrls", () => {
  it("shares one request between concurrent refreshes of a message", async () => {
    const gateway = fakeGateway([makeMessage()]);
    const urls = createAttachmentUrls({
      client: gateway.client,
      now: () => SIGNED_AT,
    });
    const [first, second] = await Promise.all([
      urls.refresh(makeMessage()),
      urls.refresh(makeMessage()),
    ]);
    expect(first).toBe(second);
    expect(gateway.requests).toEqual([{ before: 8, limit: 1 }]);
  });

  it("reuses a fresh copy within the reuse window and refetches after it", async () => {
    let now = SIGNED_AT;
    const refreshed = makeMessage({ content: "first" });
    const later = makeMessage({ content: "second" });
    const gateway = fakeGateway([refreshed, later]);
    const urls = createAttachmentUrls({
      client: gateway.client,
      now: () => now,
      reuseMs: 1_000,
    });
    expect((await urls.refresh(makeMessage()))?.content).toBe("first");
    expect((await urls.refresh(makeMessage()))?.content).toBe("first");
    now += 1_000;
    expect((await urls.refresh(makeMessage()))?.content).toBe("second");
  });

  it("skips the reuse window when forced", async () => {
    const gateway = fakeGateway([
      makeMessage({ content: "first" }),
      makeMessage({ content: "forced" }),
    ]);
    const urls = createAttachmentUrls({
      client: gateway.client,
      now: () => SIGNED_AT,
    });
    await urls.refresh(makeMessage());
    expect((await urls.refresh(makeMessage(), true))?.content).toBe("forced");
  });

  it("resolves undefined when the message no longer exists", async () => {
    const urls = createAttachmentUrls({
      client: fakeGateway([undefined]).client,
      now: () => SIGNED_AT,
    });
    expect(await urls.refresh(makeMessage())).toBeUndefined();
  });

  it("judges URL expiry by its own clock", () => {
    let now = SIGNED_AT;
    const urls = createAttachmentUrls({
      client: fakeGateway([]).client,
      now: () => now,
    });
    expect(urls.isUsable(signed(60))).toBe(true);
    now += 60_000;
    expect(urls.isUsable(signed(60))).toBe(false);
  });
});

describe("file labels", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1 KB"],
    [1025, "2 KB"],
    [-1, ""],
    [Number.NaN, ""],
  ])("formats %s bytes as %j", (bytes, label) => {
    expect(formatFileSize(bytes)).toBe(label);
  });

  it.each([
    ["report.pdf", "PDF"],
    ["archive.tar.gz", "GZ"],
    [".env", "FILE"],
    ["README", "FILE"],
    [undefined, "FILE"],
  ])("labels %s as %s", (name, label) => {
    expect(fileTypeLabel(name, "FILE")).toBe(label);
  });
});
