import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { CustomCardMessage } from "../components/MessageContent/CustomCardMessage";
import { AttachmentMessage } from "../components/MessageContent/AttachmentMessage";
import { FileViewer } from "../components/FileViewer";
import { Modal } from "../components/Modal";
import { LocalizationProvider } from "../localization/provider";
const message: Message = {
  id: 1,
  channelId: "c",
  senderId: "u2",
  type: "custom",
  customType: "link",
  content: "Product-specific fallback",
  metadata: { title: "Unregistered shape", url: "https://example.com" },
  clientMsgId: "c1",
  isDeleted: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  sendingStatus: "sent",
  attachments: [],
};
describe("review regressions", () => {
  it("preserves the unknown-card fallback for unregistered link types", () => {
    const html = renderToStaticMarkup(<CustomCardMessage message={message} />);
    expect(html).toContain("Product-specific fallback");
    expect(html).not.toContain("Unregistered shape");
    expect(html).not.toContain("href=");
  });
  it("localizes standalone attachments and keeps invalid previews dismissible", () => {
    const html = renderToStaticMarkup(
      <LocalizationProvider
        strings={{
          FILE_UNAVAILABLE: "Fichier indisponible",
          PREVIEW_UNAVAILABLE: "Aperçu indisponible",
          CLOSE: "Fermer",
        }}
      >
        <AttachmentMessage message={message} />
        <FileViewer open url="javascript:bad" onClose={() => {}} />
      </LocalizationProvider>,
    );
    expect(html).toContain("Fichier indisponible");
    expect(html).toContain("Aperçu indisponible");
    expect(html).toContain('aria-label="Fermer"');
    expect(html).not.toContain("javascript:");
  });
  it("accepts a generic dialog label and does not submit a surrounding form", () => {
    const html = renderToStaticMarkup(
      <Modal open label="Choose a room" onClose={() => {}}>
        <input />
      </Modal>,
    );
    expect(html).toContain('aria-label="Choose a room"');
    expect(html).toContain('type="button"');
  });
});
