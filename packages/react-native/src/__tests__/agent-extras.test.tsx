import React, { act, useState } from "react";
import { Text } from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import type { CardRenderProps } from "../components/cards/types";
import { MessageRenderer } from "../components/messages/MessageRenderer";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { visibleTexts } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

/** A product reasoning renderer that keeps its own state, as card renderers may. */
function StatefulReasoning({ content }: CardRenderProps) {
  const [opened] = useState("reasoning:");
  return <Text>{`${opened}${content}`}</Text>;
}

function StatefulActivity({ metadata }: CardRenderProps) {
  const [label] = useState("steps:");
  const steps = Array.isArray(metadata["activity"])
    ? metadata["activity"].length
    : 0;
  return <Text>{`${label}${steps}`}</Text>;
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
        <MessageRenderer
          message={message}
          isOwn={false}
          groupWithPrev={false}
          groupWithNext={false}
          senderIsAgent
        />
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
    expect(visibleTexts(renderer.root)).toEqual(
      expect.arrayContaining(["reasoning:checked", "steps:1"]),
    );
  });

  it("show agent extras only when the sender is an Agent participant", () => {
    const spoofed = agentMessage({ reasoning: "spoofed reasoning" });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <KithwireChatProvider client={new FakeChatClient()} userId="u1">
          <MessageRenderer
            message={spoofed}
            isOwn={false}
            groupWithPrev={false}
            groupWithNext={false}
          />
        </KithwireChatProvider>,
      );
    });
    expect(visibleTexts(renderer.root)).not.toContain("spoofed reasoning");
    expect(visibleTexts(renderer.root).join(" ")).not.toContain("Reasoning");
  });
});
