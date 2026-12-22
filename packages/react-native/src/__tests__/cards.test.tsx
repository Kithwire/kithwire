import React, { act } from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { create, type ReactTestRenderer } from "react-test-renderer";
import type { Message } from "@kithwire/chat-core";
import type { CardRenderProps } from "../components/cards/types";
import { CustomCardBubble } from "../components/messages/CustomCardBubble";
import { MessageRenderer } from "../components/messages/MessageRenderer";
import { DefaultMessageList } from "../modules/MessageList";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { byTestId, hostNodes, visibleTexts } from "./helpers/queries";

// Same FlatList replacement as message-list.test.tsx so items really render.
vi.mock("react-native", async (importOriginal) => {
  const mod = await importOriginal<Record<string, unknown>>();
  const FlatList = (props: {
    data: unknown[];
    ListHeaderComponent?: React.ReactNode;
    keyExtractor: (item: unknown) => string;
    renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
  }) =>
    React.createElement(
      "FlatList",
      null,
      props.ListHeaderComponent ?? null,
      ...props.data.map((item, index) =>
        React.createElement(
          React.Fragment,
          { key: props.keyExtractor(item) },
          props.renderItem({ item, index }),
        ),
      ),
    );
  return { ...mod, FlatList };
});

const noop = () => {};

function makeCard(overrides: Partial<Message> = {}): Message {
  return {
    id: 42,
    channelId: "ch1",
    senderId: "u2",
    type: "custom",
    customType: "action_card",
    content: "Refund request",
    metadata: { title: "Refund" },
    clientMsgId: "c42",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

const RECORD = {
  user_id: "u1",
  action: "accept",
  data: {},
  at: "2026-01-01T00:01:00Z",
};

function render(ui: React.ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(ui);
  });
  return renderer;
}

function mount(
  client: FakeChatClient,
  userId: string,
  cardRenderers: Record<string, (props: CardRenderProps) => React.ReactNode>,
  child: React.ReactElement,
): ReactTestRenderer {
  return render(
    <KithwireChatProvider
      client={client}
      userId={userId}
      cardRenderers={cardRenderers}
    >
      {child}
    </KithwireChatProvider>,
  );
}

/** A card that shows its recorded answers and offers one Accept button. */
function AnswerCard({ actions, onAction }: CardRenderProps) {
  return React.createElement(
    "Pressable",
    { testID: "accept", onPress: () => onAction("accept", { slot: 2 }) },
    React.createElement("Text", null, `answers:${actions.length}`),
  );
}

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

describe("CustomCardBubble dispatch", () => {
  it("renders the registered card with its recorded answers and sends its action", async () => {
    const client = new FakeChatClient();
    const tree = mount(
      client,
      "u1",
      { action_card: AnswerCard },
      <CustomCardBubble
        message={makeCard({ metadata: { _actions: [RECORD] } })}
      />,
    );
    expect(visibleTexts(tree.root)).toEqual(["answers:1"]);
    await act(async () => {
      await byTestId(tree.root, "accept").props["onPress"]();
    });
    expect(client.sent.filter((sent) => sent.type === "card.action")).toEqual([
      {
        type: "card.action",
        channelId: "ch1",
        messageId: 42,
        action: "accept",
        data: { slot: 2 },
      },
    ]);
  });

  for (const key of ["agent.reasoning", "agent.activity"])
    it(`never hands a member's own ${key} custom card to the Agent renderer`, () => {
      const tree = mount(
        new FakeChatClient(),
        "u1",
        {
          [key]: () => React.createElement("Text", null, "agent-only renderer"),
        },
        <MessageRenderer
          message={makeCard({ customType: key, content: "Posed as an Agent" })}
          isOwn={false}
          senderIsAgent={false}
          groupWithPrev={false}
          groupWithNext={false}
        />,
      );
      expect(visibleTexts(tree.root)).not.toContain("agent-only renderer");
      expect(visibleTexts(tree.root)).toContain("Posed as an Agent");
    });

  it("invokes a legacy onAction prop alongside the gateway send", async () => {
    const client = new FakeChatClient();
    const legacy: Array<[string, Record<string, unknown>]> = [];
    const tree = mount(
      client,
      "u1",
      { action_card: AnswerCard },
      <CustomCardBubble
        message={makeCard()}
        onAction={(action, data) => legacy.push([action, data])}
      />,
    );
    await act(async () => {
      await byTestId(tree.root, "accept").props["onPress"]();
    });
    expect(legacy).toEqual([["accept", { slot: 2 }]]);
    expect(client.sent.some((sent) => sent.type === "card.action")).toBe(true);
  });

  it("falls back to the content when the card has no custom type", () => {
    const tree = mount(
      new FakeChatClient(),
      "u1",
      { action_card: AnswerCard },
      <CustomCardBubble message={makeCard({ customType: undefined })} />,
    );
    expect(visibleTexts(tree.root)).toEqual(["Refund request"]);
  });

  it("renders the card only for users listed in visible_to", () => {
    const hidden = makeCard({ metadata: { visible_to: ["u3"] } });
    const forOthers = mount(
      new FakeChatClient(),
      "u1",
      { action_card: AnswerCard },
      <CustomCardBubble message={hidden} />,
    );
    expect(forOthers.toJSON()).toBeNull();
    const forListed = mount(
      new FakeChatClient(),
      "u3",
      { action_card: AnswerCard },
      <CustomCardBubble message={hidden} />,
    );
    expect(visibleTexts(forListed.root)).toEqual(["answers:0"]);
  });

  it("shows one edited indicator at either grouping boundary", () => {
    for (const groupWithNext of [false, true]) {
      const tree = mount(
        new FakeChatClient(),
        "u1",
        {},
        <MessageRenderer
          message={makeCard({
            type: "text",
            content: "Changed text",
            customType: undefined,
            updatedAt: "2026-09-25T10:42:00Z",
          })}
          isOwn={false}
          groupWithPrev={false}
          groupWithNext={groupWithNext}
        />,
      );
      const edited = visibleTexts(tree.root).filter((text) =>
        text.includes("Edited"),
      );
      expect(edited).toHaveLength(1);
    }
  });

  it("MessageRenderer returns null for a hidden message of any type", () => {
    const tree = mount(
      new FakeChatClient(),
      "u1",
      {},
      <MessageRenderer
        message={makeCard({
          type: "text",
          customType: undefined,
          metadata: { visible_to: ["u3"] },
        })}
        isOwn={false}
        groupWithPrev={false}
        groupWithNext={false}
      />,
    );
    expect(tree.toJSON()).toBeNull();
  });

  it("DefaultMessageList drops hidden messages before grouping", () => {
    const text = (id: number, metadata: Record<string, unknown> = {}) =>
      makeCard({
        id,
        clientMsgId: `c${id}`,
        type: "text",
        content: `message ${id}`,
        customType: undefined,
        metadata,
      });
    const tree = render(
      <DefaultMessageList
        messages={[text(1), text(2, { visible_to: ["u3"] }), text(3)]}
        loading={false}
        currentUserId="u1"
        onLoadMore={noop}
      />,
    );
    const bubbles = hostNodes(tree.root).filter(
      (node) => node.props["testID"] === "message-text",
    );
    expect(bubbles).toHaveLength(2);
    expect(visibleTexts(tree.root)).not.toContain("message 2");
  });
});
