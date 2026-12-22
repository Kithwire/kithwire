import { act, useState } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import type { CardRenderProps } from "../components/cards/types";
import { MessageContent } from "../components/MessageContent/index";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { renderedText } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

/** Product renderers that keep their own state, as card renderers may. */
function StatefulReasoning({ metadata }: CardRenderProps) {
  const [label] = useState("reasoning:");
  return <p>{`${label}${String(metadata["reasoning"])}`}</p>;
}

function StatefulActivity({ metadata }: CardRenderProps) {
  const [label] = useState("steps:");
  const steps = Array.isArray(metadata["activity"])
    ? metadata["activity"].length
    : 0;
  return <p>{`${label}${steps}`}</p>;
}

function agentMessage(metadata: Record<string, unknown>): Message {
  return {
    id: 5,
    channelId: "ch1",
    senderId: "agent-eve",
    type: "text",
    content: "Answer",
    metadata: { agent: true, ...metadata },
    clientMsgId: "c5",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
  };
}

describe("agent renderers", () => {
  it("render stateful product renderers as activity arrives after reasoning", () => {
    const client = new FakeChatClient();
    const view = (message: Message) => (
      <KithwireChatProvider
        client={client}
        userId="u1"
        cardRenderers={{
          "agent.reasoning": StatefulReasoning,
          "agent.activity": StatefulActivity,
        }}
      >
        <MessageContent message={message} isOwn={false} senderIsAgent />
      </KithwireChatProvider>
    );
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(view(agentMessage({ reasoning: "checked" })));
    });
    const activity = [{ id: "a1", label: "Search", status: "done" }];
    act(() => {
      renderer.update(view(agentMessage({ reasoning: "checked", activity })));
    });
    expect(renderedText(renderer.root)).toContain("reasoning:checked");
    expect(renderedText(renderer.root)).toContain("steps:1");
  });
});
