import { describe, it, expect } from "vitest";
import { getMessageType } from "../utils/message-type";
import type { Message } from "../types/message";

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "ch-1",
    senderId: "user-1",
    type: "text",
    content: "hello",
    metadata: {},
    clientMsgId: "cmsg-1",
    isDeleted: false,
    createdAt: "2026-04-09T10:00:00Z",
    updatedAt: "2026-04-09T10:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

describe("getMessageType", () => {
  it("returns 'text' for text messages", () => {
    expect(getMessageType(makeMessage({ type: "text" }))).toBe("text");
  });

  it("returns 'system' for system messages", () => {
    expect(getMessageType(makeMessage({ type: "system" }))).toBe("system");
  });

  it("returns 'custom' for custom messages", () => {
    expect(getMessageType(makeMessage({ type: "custom" }))).toBe("custom");
  });

  it("returns 'file.image' for image attachments", () => {
    expect(
      getMessageType(
        makeMessage({
          type: "file",
          attachments: [
            {
              id: 1,
              storageKey: "k",
              fileName: "photo.jpg",
              mimeType: "image/jpeg",
              fileSize: 1000,
            },
          ],
        }),
      ),
    ).toBe("file.image");
  });

  it("returns 'file.video' for video attachments", () => {
    expect(
      getMessageType(
        makeMessage({
          type: "file",
          attachments: [
            {
              id: 1,
              storageKey: "k",
              fileName: "clip.mp4",
              mimeType: "video/mp4",
              fileSize: 5000,
            },
          ],
        }),
      ),
    ).toBe("file.video");
  });

  it("returns 'file' for other file types", () => {
    expect(
      getMessageType(
        makeMessage({
          type: "file",
          attachments: [
            {
              id: 1,
              storageKey: "k",
              fileName: "doc.pdf",
              mimeType: "application/pdf",
              fileSize: 2000,
            },
          ],
        }),
      ),
    ).toBe("file");
  });

  it("returns 'file' when no attachments on file message", () => {
    expect(getMessageType(makeMessage({ type: "file" }))).toBe("file");
  });
});

describe("getMessageType for data outside the type", () => {
  it("resolves an unknown message type to unknown", () => {
    expect(
      getMessageType(makeMessage({ type: "voice" as Message["type"] })),
    ).toBe("unknown");
  });

  it.each([
    ["IMAGE/PNG", "file.image"],
    [undefined, "file"],
  ])("resolves a file whose MIME type is %s to %s", (mimeType, expected) => {
    const attachment = { mimeType } as NonNullable<
      Message["attachments"]
    >[number];
    expect(
      getMessageType(makeMessage({ type: "file", attachments: [attachment] })),
    ).toBe(expected);
  });
});
