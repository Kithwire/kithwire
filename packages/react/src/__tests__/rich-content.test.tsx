import { CardRegistryContext } from "../providers/KithwireChatProvider";
import { CardRegistry } from "../components/cards/CardRegistry";
import { builtinCardRenderers } from "../components/cards/builtins";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { AttachmentMessage } from "../components/MessageContent/AttachmentMessage";
import { CustomCardMessage } from "../components/MessageContent/CustomCardMessage";
import { MessageContent } from "../components/MessageContent";
const message: Message = {
  id: 1,
  channelId: "c",
  senderId: "alice",
  type: "file",
  content: "Shared files",
  metadata: {},
  clientMsgId: "m",
  isDeleted: false,
  createdAt: "2026-09-19T10:00:00Z",
  updatedAt: "2026-09-19T10:00:00Z",
  sendingStatus: "sent",
  attachments: [
    {
      id: 1,
      storageKey: "pdf",
      fileName: "notes.pdf",
      mimeType: "application/pdf",
      fileSize: 1234,
      url: "https://example.com/notes.pdf",
    },
    {
      id: 2,
      storageKey: "video",
      fileName: "demo.mp4",
      mimeType: "video/mp4",
      fileSize: 2048,
      url: "https://example.com/demo.mp4",
    },
  ],
};
describe("rich content defaults", () => {
  it("renders independent controls for every attachment and keeps the caption", () => {
    const html = renderToStaticMarkup(<AttachmentMessage message={message} />);
    expect(html).toContain("Open file: notes.pdf");
    expect(html).toContain("Play video: demo.mp4");
    expect(html).toContain("Play video");
    expect(html).toContain("Shared files");
  });
  it("renders explicitly registered built-in cards and rejects unsafe link destinations", () => {
    const html = renderToStaticMarkup(
      <CardRegistryContext.Provider
        value={CardRegistry.fromMap(builtinCardRenderers)}
      >
        <CustomCardMessage
          message={{
            ...message,
            type: "custom",
            customType: "link_preview",
            metadata: { title: "Preview", url: "javascript:alert(1)" },
          }}
        />
      </CardRegistryContext.Provider>,
    );
    expect(html).toContain("Preview");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("href=");
  });
  it("handles malformed action metadata and suppresses deleted attachments", () => {
    expect(() =>
      renderToStaticMarkup(
        <CustomCardMessage
          message={{
            ...message,
            type: "custom",
            customType: "action_card",
            metadata: { actions: [null, { id: 4, label: {} }, "bad"] },
          }}
        />,
      ),
    ).not.toThrow();
    const html = renderToStaticMarkup(
      <MessageContent
        message={{ ...message, isDeleted: true }}
        isOwn={false}
      />,
    );
    expect(html).toContain("Message deleted");
    expect(html).not.toContain("Open file");
  });
});
