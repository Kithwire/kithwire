import { describe, it, expect } from "vitest";
import {
  normalizeChannel,
  normalizeMessage,
  normalizeAttachment,
  normalizeUploadUrlResponse,
  normalizeParticipant,
  getCardActions,
} from "../client/normalize";
import type { Message } from "../types/message";

describe("normalizeAttachment", () => {
  it("maps snake_case fields to camelCase", () => {
    const raw = {
      id: 42,
      storage_key: "channels/ch1/files/abc.jpg",
      file_name: "photo.jpg",
      mime_type: "image/jpeg",
      file_size: 102400,
      thumbnail_key: "channels/ch1/thumbs/abc.jpg",
      url: "https://s3.example.com/photo.jpg?sig=abc",
    };
    const result = normalizeAttachment(raw);
    expect(result).toEqual({
      id: 42,
      storageKey: "channels/ch1/files/abc.jpg",
      fileName: "photo.jpg",
      mimeType: "image/jpeg",
      fileSize: 102400,
      thumbnailKey: "channels/ch1/thumbs/abc.jpg",
      url: "https://s3.example.com/photo.jpg?sig=abc",
    });
  });

  it("handles missing optional fields", () => {
    const raw = {
      id: 1,
      storage_key: "key",
      file_name: "doc.pdf",
      mime_type: "application/pdf",
      file_size: 500,
    };
    const result = normalizeAttachment(raw);
    expect(result.thumbnailKey).toBeUndefined();
    expect(result.url).toBeUndefined();
  });
});

describe("normalizeUploadUrlResponse", () => {
  it("maps snake_case fields to camelCase", () => {
    const raw = {
      upload_url: "https://s3.example.com/put?sig=xyz",
      storage_key: "channels/ch1/files/new.jpg",
      expires_at: "2026-04-13T12:00:00Z",
    };
    const result = normalizeUploadUrlResponse(raw);
    expect(result).toEqual({
      uploadUrl: "https://s3.example.com/put?sig=xyz",
      storageKey: "channels/ch1/files/new.jpg",
      expiresAt: "2026-04-13T12:00:00Z",
    });
  });
});

describe("normalizeMessage with attachments", () => {
  it("normalizes each attachment in the array", () => {
    const raw = {
      id: 100,
      channel_id: "ch-1",
      sender_id: "user-1",
      type: "file",
      content: "photo.jpg",
      metadata: {},
      client_msg_id: "abc-123",
      is_deleted: false,
      created_at: "2026-04-13T10:00:00Z",
      updated_at: "2026-04-13T10:00:00Z",
      attachments: [
        {
          id: 1,
          storage_key: "channels/ch-1/files/a.jpg",
          file_name: "photo.jpg",
          mime_type: "image/jpeg",
          file_size: 1024,
          url: "https://s3.example.com/a.jpg",
        },
      ],
    };
    const result = normalizeMessage(raw);
    expect(result.type).toBe("file");
    expect(result.attachments).toHaveLength(1);
    expect(result.attachments![0]!.storageKey).toBe(
      "channels/ch-1/files/a.jpg",
    );
    expect(result.attachments![0]!.fileName).toBe("photo.jpg");
    expect(result.attachments![0]!.url).toBe("https://s3.example.com/a.jpg");
  });

  it("returns undefined attachments when not present", () => {
    const raw = {
      id: 101,
      channel_id: "ch-1",
      sender_id: "user-1",
      type: "text",
      content: "hello",
      metadata: {},
      client_msg_id: "def-456",
      is_deleted: false,
      created_at: "2026-04-13T10:00:00Z",
      updated_at: "2026-04-13T10:00:00Z",
    };
    const result = normalizeMessage(raw);
    expect(result.attachments).toBeUndefined();
  });

  it("handles empty attachments array", () => {
    const raw = {
      id: 102,
      channel_id: "ch-1",
      sender_id: "user-1",
      type: "text",
      content: "hello",
      metadata: {},
      client_msg_id: "ghi-789",
      is_deleted: false,
      created_at: "2026-04-13T10:00:00Z",
      updated_at: "2026-04-13T10:00:00Z",
      attachments: [],
    };
    const result = normalizeMessage(raw);
    expect(result.attachments).toEqual([]);
  });

  it("returns undefined when attachments is a non-array truthy value", () => {
    const raw = {
      id: 103,
      channel_id: "ch-1",
      sender_id: "user-1",
      type: "file",
      content: "hello",
      metadata: {},
      client_msg_id: "jkl-012",
      is_deleted: false,
      created_at: "2026-04-13T10:00:00Z",
      updated_at: "2026-04-13T10:00:00Z",
      attachments: "invalid",
    };
    const result = normalizeMessage(raw);
    expect(result.attachments).toBeUndefined();
  });
});

describe("normalizeParticipant isAgent", () => {
  const base = {
    user_id: "u-1",
    role: "member",
    joined_at: "2026-04-13T10:00:00Z",
    is_online: false,
  };

  it("distinguishes reported offline from missing or invalid presence", () => {
    expect(normalizeParticipant(base)).toMatchObject({
      isOnline: false,
      presenceKnown: true,
    });
    expect(normalizeParticipant({ ...base, is_online: true })).toMatchObject({
      isOnline: true,
      presenceKnown: true,
    });
    for (const value of [undefined, null, "false", 1]) {
      expect(normalizeParticipant({ ...base, is_online: value })).toMatchObject(
        {
          isOnline: false,
          presenceKnown: false,
        },
      );
    }
  });

  it("is true only when metadata.agent is strictly boolean true", () => {
    expect(
      normalizeParticipant({ ...base, metadata: { agent: true } }).isAgent,
    ).toBe(true);
    expect(
      normalizeParticipant({ ...base, metadata: { agent: "true" } }).isAgent,
    ).toBe(false);
    expect(
      normalizeParticipant({ ...base, metadata: { agent: 1 } }).isAgent,
    ).toBe(false);
    expect(normalizeParticipant(base).isAgent).toBe(false);
  });

  it("still exposes the raw metadata untouched", () => {
    const result = normalizeParticipant({
      ...base,
      metadata: { agent: true, displayName: "Eve" },
    });
    expect(result.metadata).toEqual({ agent: true, displayName: "Eve" });
    expect(result.userId).toBe("u-1");
  });
});

describe("getCardActions", () => {
  const card = (metadata: Record<string, unknown> | undefined): Message =>
    ({
      id: 42,
      channelId: "ch-1",
      senderId: "agent-1",
      type: "custom",
      content: "",
      metadata: metadata as Record<string, unknown>,
      clientMsgId: "",
      isDeleted: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      sendingStatus: "sent",
    }) as Message;
  const valid = {
    user_id: "user-2",
    action: "confirm",
    data: { slot: "10:00" },
    at: "2026-01-01T00:00:01.000Z",
  };

  it("returns [] when metadata has no _actions key", () => {
    expect(getCardActions(card({}))).toEqual([]);
    expect(getCardActions(card(undefined))).toEqual([]);
  });

  it("returns [] when _actions is not an array", () => {
    expect(getCardActions(card({ _actions: "confirm" }))).toEqual([]);
    expect(getCardActions(card({ _actions: { ...valid } }))).toEqual([]);
    expect(getCardActions(card({ _actions: null }))).toEqual([]);
  });

  it("returns [] when no entry is an object", () => {
    expect(getCardActions(card({ _actions: [1, "x", null, []] }))).toEqual([]);
  });

  it("converts user_id to userId", () => {
    expect(getCardActions(card({ _actions: [valid] }))).toEqual([
      {
        userId: "user-2",
        action: "confirm",
        data: { slot: "10:00" },
        at: "2026-01-01T00:00:01.000Z",
      },
    ]);
  });

  it("skips malformed entries individually and keeps order", () => {
    const second = { ...valid, user_id: "user-3", action: "decline" };
    const result = getCardActions(
      card({
        _actions: [
          valid,
          { ...valid, user_id: 7 },
          { ...valid, action: undefined },
          { ...valid, at: 123 },
          "garbage",
          second,
        ],
      }),
    );
    expect(result.map((r) => [r.userId, r.action])).toEqual([
      ["user-2", "confirm"],
      ["user-3", "decline"],
    ]);
  });

  it("defaults data to {} when missing or not an object", () => {
    const { data: _omitted, ...withoutData } = valid;
    const result = getCardActions(
      card({
        _actions: [
          withoutData,
          { ...valid, data: "yes" },
          { ...valid, data: [1] },
        ],
      }),
    );
    expect(result.map((r) => r.data)).toEqual([{}, {}, {}]);
  });
});

describe("nullable wire fields", () => {
  it("leaves fields the wire carries as null absent in the domain types", () => {
    const message = normalizeMessage({
      id: 1,
      channel_id: "ch",
      sender_id: "u",
      type: "text",
      content: "",
      metadata: {},
      client_msg_id: "c",
      custom_type: null,
      parent_id: null,
      created_at: "2026-10-05T00:00:00Z",
      attachments: [
        {
          id: 1,
          storage_key: "k",
          file_name: "f",
          mime_type: "text/plain",
          file_size: 1,
          thumbnail_key: null,
        },
      ],
    });
    expect(message.customType).toBeUndefined();
    expect(message.parentId).toBeUndefined();
    expect(message.attachments?.[0]?.thumbnailKey).toBeUndefined();
  });

  it("refuses REST capabilities outside CLIENT_ACTIONS", () => {
    const channel = {
      id: "ch",
      type: "t",
      created_at: "2026-10-05T00:00:00Z",
      updated_at: "2026-10-05T00:00:00Z",
    };
    expect(
      normalizeChannel({ ...channel, my_capabilities: ["message.send"] })
        .myCapabilities,
    ).toEqual(["message.send"]);
    expect(() =>
      normalizeChannel({ ...channel, my_capabilities: ["messages.read"] }),
    ).toThrow("Invalid capabilities");
  });
});
