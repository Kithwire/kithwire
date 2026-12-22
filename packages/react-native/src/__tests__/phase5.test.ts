import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, it, expect } from "vitest";
import { createStandardTheme, StandardThemes } from "../theme/standard";
import { EnglishStringSet } from "../localization/en";
import { CardRegistry } from "../components/cards/CardRegistry";
import { getMessageType } from "@kithwire/chat-core";
import type { Message, Channel } from "@kithwire/chat-core";

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "ch1",
    senderId: "u1",
    type: "text",
    content: "hello",
    metadata: {},
    clientMsgId: "c1",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

function makeChannel(): Channel {
  return {
    id: "ch1",
    type: "test",
    status: "active",
    participants: [],
    metadata: {},
    createdAt: "",
    updatedAt: "",
    unreadCount: 0,
  };
}

describe("Theming", () => {
  it("createStandardTheme returns the light theme by default", () => {
    expect(createStandardTheme()).toEqual(StandardThemes.light);
  });

  it("createStandardTheme applies overrides over the chosen appearance", () => {
    const theme = createStandardTheme({
      appearance: "dark",
      overrides: { palette: { primary: "#FF0000" } },
    });
    expect(theme.palette.primary).toBe("#FF0000");
    expect(theme.palette.background).toBe(
      StandardThemes.dark.palette.background,
    );
  });

  it("the dark theme has different colors from the light theme", () => {
    expect(StandardThemes.dark.palette.background).not.toBe(
      StandardThemes.light.palette.background,
    );
  });
});

describe("Localization", () => {
  it("EnglishStringSet has all required keys", () => {
    expect(EnglishStringSet.SEND_BUTTON).toBe("Send");
    expect(EnglishStringSet.MESSAGE_INPUT_PLACEHOLDER).toBe("Type a message");
    expect(EnglishStringSet.HEADER_TITLE(makeChannel())).toBe("test");
    expect(EnglishStringSet.TYPING_INDICATOR(["Bob"], 1)).toBe(
      "Bob is typing…",
    );
    expect(EnglishStringSet.TYPING_INDICATOR([], 1)).toBe("Someone is typing…");
    expect(EnglishStringSet.TYPING_INDICATOR(["Bob", "Carol"], 2)).toBe(
      "Bob and Carol are typing…",
    );
    expect(EnglishStringSet.TYPING_INDICATOR(["Bob"], 3)).toBe(
      "3 people are typing…",
    );
    expect(EnglishStringSet.NEW_MESSAGES(3)).toBe("3 new messages");
    expect(EnglishStringSet.NEW_MESSAGES(1)).toBe("1 new message");
  });
});

describe("CardRegistry", () => {
  it("registers and retrieves card renderers", () => {
    const registry = new CardRegistry();
    const renderer = () => null;
    registry.register("refund_request", renderer);

    expect(registry.has("refund_request")).toBe(true);
    expect(registry.get("refund_request")).toBe(renderer);
  });

  it("returns undefined for unregistered types", () => {
    const registry = new CardRegistry();
    expect(registry.has("unknown")).toBe(false);
    expect(registry.get("unknown")).toBeUndefined();
  });

  it("CardRegistry.fromMap creates from object", () => {
    const registry = CardRegistry.fromMap({
      refund_request: () => null,
      order_summary: () => null,
    });
    expect(registry.has("refund_request")).toBe(true);
    expect(registry.has("order_summary")).toBe(true);
    expect(registry.has("other")).toBe(false);
  });
});

describe("Message Type Dispatch", () => {
  it("resolves text messages", () => {
    expect(getMessageType(makeMsg({ type: "text" }))).toBe("text");
  });

  it("resolves system messages", () => {
    expect(getMessageType(makeMsg({ type: "system" }))).toBe("system");
  });

  it("resolves custom messages", () => {
    expect(
      getMessageType(makeMsg({ type: "custom", customType: "refund_request" })),
    ).toBe("custom");
  });

  it("resolves file.image from mime type", () => {
    expect(
      getMessageType(
        makeMsg({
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

  it("resolves file.video from mime type", () => {
    expect(
      getMessageType(
        makeMsg({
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

  it("resolves generic file", () => {
    expect(
      getMessageType(
        makeMsg({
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
});

describe("ConnectionStatusBanner", () => {
  it("renders for non-connected states", async () => {
    const { ConnectionStatusBanner } = await import(
      "../components/indicators/ConnectionStatusBanner"
    );
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        createElement(ConnectionStatusBanner, { state: "connected" }),
      );
    });
    expect(renderer.toJSON()).toBeNull();
    await act(async () => {
      renderer.update(
        createElement(ConnectionStatusBanner, { state: "disconnected" }),
      );
    });
    expect(renderer.toJSON()).not.toBeNull();
    await act(async () => {
      renderer.unmount();
    });
  });
});
