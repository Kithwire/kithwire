import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { FileViewer } from "../components/FileViewer";
import { AttachmentMessage } from "../components/MessageContent/AttachmentMessage";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { byRole, renderedText } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

function photo(url: string): Message {
  return {
    id: 9,
    channelId: "ch1",
    senderId: "u2",
    type: "file",
    content: "",
    metadata: {},
    clientMsgId: "c9",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
    attachments: [
      {
        id: 1,
        storageKey: "photo",
        fileName: "photo.png",
        mimeType: "image/png",
        fileSize: 10,
        url,
      },
    ],
  };
}

function view(client: FakeChatClient, message: Message) {
  return (
    <KithwireChatProvider client={client} userId="u1">
      <AttachmentMessage message={message} />
    </KithwireChatProvider>
  );
}

async function mount(client: FakeChatClient, message: Message) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(view(client, message));
  });
  return renderer;
}

const imageSrc = (renderer: ReactTestRenderer) =>
  renderer.root.findAllByType("img")[0]?.props["src"];

describe("AttachmentTile", () => {
  it("clears a failed retry's error once a later retry succeeds", async () => {
    const client = new FakeChatClient();
    const replies = [
      Promise.reject(new Error("gateway unavailable")),
      Promise.resolve({
        messages: [photo("https://cdn.example/fresh.png")],
        hasMore: false,
      }),
    ];
    replies[0]?.catch(() => {});
    client.answerGetMessages = () =>
      replies.shift() ?? Promise.reject(new Error("no more replies"));
    const tree = await mount(client, photo("https://cdn.example/old.png"));

    await act(async () => {
      tree.root.findByType("img").props["onError"]();
    });
    const retry = () =>
      byRole(tree.root, "button").find((node) =>
        renderedText(node).includes("Retry preview"),
      );
    await act(async () => {
      await retry()?.props["onClick"]();
    });
    expect(byRole(tree.root, "alert")).toHaveLength(1);
    expect(renderedText(tree.root)).toContain(
      "File unavailable. Please try again.",
    );
    expect(renderedText(tree.root)).not.toContain("gateway unavailable");

    await act(async () => {
      await retry()?.props["onClick"]();
    });
    expect(byRole(tree.root, "alert")).toHaveLength(0);
    expect(imageSrc(tree)).toBe("https://cdn.example/fresh.png");
  });

  it("follows a replaced message's attachment URL", async () => {
    const client = new FakeChatClient();
    const tree = await mount(client, photo("https://cdn.example/a.png"));
    await act(async () => {
      tree.update(view(client, photo("https://cdn.example/b.png")));
    });
    expect(imageSrc(tree)).toBe("https://cdn.example/b.png");
  });

  it("never renders an attachment source that is not http(s)", async () => {
    const tree = await mount(
      new FakeChatClient(),
      photo("javascript:alert(1)"),
    );
    expect(tree.root.findAllByType("img")).toHaveLength(0);
    expect(renderedText(tree.root)).toContain("Preview unavailable");
  });
});

describe("FileViewer", () => {
  it("embeds a PDF without sending a referrer to storage", () => {
    const html = renderToStaticMarkup(
      <FileViewer
        open
        url="https://cdn.example/report.pdf"
        mimeType="application/pdf"
        onClose={() => {}}
      />,
    );
    const frame = html.match(/<iframe[^>]*>/)?.[0] ?? "";
    expect(frame).toMatch(/referrerPolicy="no-referrer"/i);
  });
});
