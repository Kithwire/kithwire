import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { AttachmentBubble } from "../components/messages/AttachmentBubble";
import { ChatProvider } from "../providers/ChatProvider";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import {
  buttonWithText,
  byLabel,
  byRole,
  hostNodes,
  isHost,
  visibleTexts,
} from "./helpers/queries";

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

async function mount(client: FakeChatClient, message: Message) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <ChatProvider client={client} userId="u1">
        <AttachmentBubble message={message} />
      </ChatProvider>,
    );
  });
  return renderer;
}

const imageSource = (renderer: ReactTestRenderer) =>
  hostNodes(renderer.root).find(
    (node) =>
      isHost(node, "Image") && !node.props["accessibilityElementsHidden"],
  )?.props["source"];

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
      byLabel(tree.root, "photo.png").props["onError"]();
    });
    const retry = () => buttonWithText(tree.root, "Retry preview");
    await act(async () => {
      await retry().props["onPress"]();
    });
    expect(byRole(tree.root, "alert")).toHaveLength(1);
    expect(visibleTexts(tree.root)).toContain(
      "File unavailable. Please try again.",
    );
    expect(visibleTexts(tree.root)).not.toContain("gateway unavailable");

    await act(async () => {
      await retry().props["onPress"]();
    });
    expect(byRole(tree.root, "alert")).toHaveLength(0);
    expect(imageSource(tree)).toEqual({ uri: "https://cdn.example/fresh.png" });
  });

  it("follows a replaced message's attachment URL", async () => {
    const client = new FakeChatClient();
    const tree = await mount(client, photo("https://cdn.example/a.png"));
    await act(async () => {
      tree.update(
        <ChatProvider client={client} userId="u1">
          <AttachmentBubble message={photo("https://cdn.example/b.png")} />
        </ChatProvider>,
      );
    });
    expect(imageSource(tree)).toEqual({ uri: "https://cdn.example/b.png" });
  });

  it("never renders an attachment source that is not http(s)", async () => {
    const tree = await mount(new FakeChatClient(), photo("file:///etc/passwd"));
    expect(imageSource(tree)).toBeUndefined();
  });
});
