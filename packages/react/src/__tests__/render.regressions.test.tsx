import type { Message } from "@kithwire/chat-core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MessageTimeline } from "../components/ChatUI/MessageTimeline";
import { MessageContent } from "../components/MessageContent";
import { CardRegistryContext } from "../providers/KithwireChatProvider";
import { channel, expectSafe, registry, render } from "./helpers/render-check";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(() => vi.restoreAllMocks());

// Shrunk counterexamples of render.properties.test.tsx, kept as named cases.
describe("rendering regressions", () => {
  const base: Message = {
    id: 1,
    channelId: "ch1",
    senderId: "me",
    type: "text",
    content: "",
    metadata: {},
    clientMsgId: "client-0",
    isDeleted: false,
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
    sendingStatus: "pending",
  };

  it("renders a message type this client does not know as the unknown-message fallback", () => {
    const { html, warnings } = render(
      <MessageContent
        message={{ ...base, type: "voice" as Message["type"] }}
        isOwn={false}
      />,
    );
    expect(warnings).toEqual([]);
    expect(html).toContain('data-testid="unknown-message"');
  });

  it("renders a file whose attachment lacks every field", () => {
    const attachment = {} as NonNullable<Message["attachments"]>[number];
    expectSafe(
      render(
        <MessageContent
          message={{
            ...base,
            type: "file",
            attachments: [attachment, attachment],
          }}
          isOwn={false}
        />,
      ),
    );
  });

  it("renders an Agent's activity items that repeat an id", () => {
    const item = { id: "a", label: "", status: "pending" };
    expectSafe(
      render(
        <MessageContent
          message={{
            ...base,
            senderId: "agent",
            metadata: { activity: [item, item] },
          }}
          isOwn={false}
          senderIsAgent
        />,
      ),
    );
  });

  it("offers an action card's repeated action id once", () => {
    const option = { id: "approve", label: "Approve" };
    const { html, warnings } = render(
      <CardRegistryContext.Provider value={registry}>
        <MessageContent
          message={{
            ...base,
            type: "custom",
            customType: "action",
            metadata: { actions: [option, { ...option, label: "Again" }] },
          }}
          isOwn={false}
        />
      </CardRegistryContext.Provider>,
    );
    expect(warnings).toEqual([]);
    expect(html).toContain("Approve");
    expect(html).not.toContain("Again");
  });

  it("renders timeline rows without spreading their key into props", () => {
    expectSafe(
      render(
        <MessageTimeline
          channel={channel}
          messages={[base]}
          currentUserId="me"
          enableMessageGrouping
          onLoadMore={() => {}}
        />,
      ),
    );
  });
});
