import { describe, it, expect } from "vitest";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { renderToStaticMarkup } from "react-dom/server";
import type { Message } from "@kithwire/chat-core";
import { CardRegistry } from "../components/cards/CardRegistry";
import type { CardRenderProps } from "../components/cards/types";
import {
  AGENT_REASONING_KEY,
  buildAgentRenderProps,
  getAgentExtras,
} from "../components/cards/agent-renderers";
import { MessageContent } from "../components/MessageContent/index";
import { CustomCardMessage } from "../components/MessageContent/CustomCardMessage";
import {
  KithwireChatProvider,
  CardRegistryContext,
} from "../providers/KithwireChatProvider";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { byRole, renderedText } from "./helpers/queries";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function makeCard(overrides: Partial<Message> = {}): Message {
  return {
    id: 42,
    channelId: "ch1",
    senderId: "u2",
    type: "custom",
    customType: "action_card",
    content: "Refund request",
    metadata: {
      title: "Refund",
      actions: [{ id: "accept", label: "Accept" }],
    },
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

const EMPTY_ROOT = '<div data-testid="kithwire-chat-root"></div>';

/** Server-renders under the real provider; effects do not run. */
function renderUnder(
  client: FakeChatClient,
  userId: string,
  registry: Record<string, (props: CardRenderProps) => React.ReactNode>,
  child: React.ReactElement,
): string {
  return renderToStaticMarkup(
    createElement(KithwireChatProvider, {
      client,
      userId,
      cardRenderers: registry,
      children: child,
    }),
  );
}

/** Mounts under the real provider so the card's buttons can be pressed. */
function mountUnder(
  client: FakeChatClient,
  registry: Record<string, (props: CardRenderProps) => React.ReactNode>,
  child: React.ReactElement,
): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      createElement(KithwireChatProvider, {
        client,
        userId: "u1",
        cardRenderers: registry,
        children: child,
      }),
    );
  });
  return renderer;
}

/** A card that shows its recorded answers and offers one Accept button. */
function AnswerCard({ actions, onAction }: CardRenderProps) {
  return createElement(
    "button",
    { type: "button", onClick: () => onAction("accept", { slot: 2 }) },
    `answers:${actions.length}`,
  );
}

const cardActions = (client: FakeChatClient) =>
  client.sent.filter((sent) => sent.type === "card.action");

describe("agent render props", () => {
  it("carry the card handler and answers, and reject without a client", () => {
    const msg = makeCard({
      metadata: { agent: true, reasoning: "why", _actions: [RECORD] },
    });
    const props = buildAgentRenderProps(
      msg,
      AGENT_REASONING_KEY,
      getAgentExtras(msg, true)!,
    );
    expect(props.actions).toHaveLength(1);
    expect(props.customType).toBe("agent.reasoning");
    return expect(props.onAction("x")).rejects.toThrow("Not connected");
  });
});

describe("CustomCardMessage / MessageContent dispatch", () => {
  it("renders the registered card with its answers and sends its action", async () => {
    const client = new FakeChatClient();
    const tree = mountUnder(
      client,
      { action_card: AnswerCard },
      createElement(MessageContent, {
        message: makeCard({
          metadata: { title: "Refund", _actions: [RECORD] },
        }),
        isOwn: false,
      }),
    );
    expect(renderedText(tree.root)).toBe("answers:1");
    await act(async () => {
      byRole(tree.root, "button")[0]?.props["onClick"]();
    });
    expect(cardActions(client)).toEqual([
      {
        type: "card.action",
        channelId: "ch1",
        messageId: 42,
        action: "accept",
        data: { slot: 2 },
      },
    ]);
    act(() => tree.unmount());
  });

  it("MessageContent renders nothing when visible_to excludes the current user", () => {
    const hidden = makeCard({ metadata: { visible_to: ["u3"] } });
    const card = () => createElement("div", null, "card");
    expect(
      renderUnder(
        new FakeChatClient(),
        "u1",
        { action_card: card },
        createElement(MessageContent, { message: hidden, isOwn: false }),
      ),
    ).toBe(EMPTY_ROOT);
    // Text messages honour the hint too.
    expect(
      renderUnder(
        new FakeChatClient(),
        "u1",
        {},
        createElement(MessageContent, {
          message: makeCard({
            type: "text",
            customType: undefined,
            metadata: { visible_to: ["u3"] },
          }),
          isOwn: false,
        }),
      ),
    ).toBe(EMPTY_ROOT);
    // Included users see it.
    expect(
      renderUnder(
        new FakeChatClient(),
        "u3",
        { action_card: card },
        createElement(MessageContent, { message: hidden, isOwn: false }),
      ),
    ).toContain("card");
  });

  it("CustomCardMessage guards visible_to itself and falls back without a renderer", () => {
    const hidden = makeCard({ metadata: { visible_to: ["u3"] } });
    expect(
      renderUnder(
        new FakeChatClient(),
        "u1",
        { action_card: () => createElement("div", null, "card") },
        createElement(CustomCardMessage, { message: hidden }),
      ),
    ).toBe(EMPTY_ROOT);
    // Without a provider there is no current user; an unrestricted card
    // still falls back to its content.
    expect(
      renderToStaticMarkup(
        createElement(
          CardRegistryContext.Provider,
          { value: new CardRegistry() },
          createElement(CustomCardMessage, { message: makeCard() }),
        ),
      ),
    ).toContain("Refund request");
  });

  for (const key of ["agent.reasoning", "agent.activity"])
    it(`never hands a member's own ${key} custom card to the Agent renderer`, () => {
      const html = renderUnder(
        new FakeChatClient(),
        "u1",
        { [key]: () => createElement("div", null, "agent-only renderer") },
        createElement(MessageContent, {
          message: makeCard({ customType: key, content: "Posed as an Agent" }),
          isOwn: false,
          senderIsAgent: false,
        }),
      );
      expect(html).not.toContain("agent-only renderer");
      expect(html).toContain("Posed as an Agent");
    });

  it("invokes a legacy onAction prop alongside the gateway send", async () => {
    const client = new FakeChatClient();
    const legacy: Array<[string, Record<string, unknown>]> = [];
    const tree = mountUnder(
      client,
      { action_card: AnswerCard },
      createElement(CustomCardMessage, {
        message: makeCard(),
        onAction: (action, data) => legacy.push([action, data]),
      }),
    );
    await act(async () => {
      byRole(tree.root, "button")[0]?.props["onClick"]();
    });
    expect(legacy).toEqual([["accept", { slot: 2 }]]);
    expect(cardActions(client)).toHaveLength(1);
    act(() => tree.unmount());
  });
});
