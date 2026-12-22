import { describe, it, expect } from "vitest";
import type { Message, StreamUpdate } from "@kithwire/chat-core";
import { messageReducer } from "@kithwire/chat-core";
import { CardRegistry } from "../components/cards/CardRegistry";
import {
  AGENT_ACTIVITY_KEY,
  AGENT_REASONING_KEY,
  buildActivityRenderProps,
  buildReasoningRenderProps,
  resolveAgentExtras,
  resolveAgentRenderer,
} from "../components/cards/agent-renderers";

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "ch1",
    senderId: "u1",
    type: "text",
    content: "hi",
    metadata: {},
    clientMsgId: "cmsg1",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

function makeUpdate(overrides: Partial<StreamUpdate> = {}): StreamUpdate {
  return {
    channelId: "ch1",
    streamId: "stream-1",
    kind: "text",
    text: "Hel",
    senderId: "agent-1",
    ...overrides,
  };
}

const ACTIVITY_JSON =
  '[{"id":"a","label":"Searching","status":"running"},{"id":"b","label":"Reading","status":"pending"}]';

describe("agent renderer resolution", () => {
  const fallback = () => null;

  it("falls back to the default when nothing is registered", () => {
    expect(resolveAgentRenderer(null, AGENT_REASONING_KEY, fallback)).toBe(
      fallback,
    );
    expect(
      resolveAgentRenderer(new CardRegistry(), AGENT_ACTIVITY_KEY, fallback),
    ).toBe(fallback);
  });

  it("prefers agent.reasoning / agent.activity renderers from the CardRegistry", () => {
    const reasoning = () => null;
    const activity = () => null;
    const registry = CardRegistry.fromMap({
      "agent.reasoning": reasoning,
      "agent.activity": activity,
    });
    expect(resolveAgentRenderer(registry, AGENT_REASONING_KEY, fallback)).toBe(
      reasoning,
    );
    expect(resolveAgentRenderer(registry, AGENT_ACTIVITY_KEY, fallback)).toBe(
      activity,
    );
  });

  it("builds CardRenderProps-compatible props for both keys", () => {
    const msg = makeMsg({ metadata: { agent: true } });
    const items = [{ id: "a", label: "Searching", status: "done" as const }];
    const reasoning = buildReasoningRenderProps(msg, "because");
    expect(reasoning).toMatchObject({
      message: msg,
      messageId: 1,
      customType: "agent.reasoning",
      metadata: { agent: true, reasoning: "because" },
      content: "because",
      actions: [],
    });
    expect(buildActivityRenderProps(msg, items)).toMatchObject({
      message: msg,
      customType: "agent.activity",
      metadata: { agent: true, activity: items },
      content: JSON.stringify(items),
    });
    // Client-less default rejects rather than throwing.
    return expect(reasoning.onAction("x")).rejects.toThrow("Not connected");
  });

  it("resolveAgentExtras reads live snapshots and persisted final metadata", () => {
    const at = "2026-01-01T00:00:00Z";
    let live = messageReducer([], {
      type: "stream",
      update: makeUpdate({ kind: "reasoning", text: "why" }),
      at,
    });
    live = messageReducer(live, {
      type: "stream",
      update: makeUpdate({ kind: "activity", text: ACTIVITY_JSON }),
      at,
    });
    expect(resolveAgentExtras(live[0]!, true)).toEqual({
      reasoning: "why",
      activity: [
        { id: "a", label: "Searching", status: "running" },
        { id: "b", label: "Reading", status: "pending" },
      ],
      streaming: true,
    });

    const persisted = makeMsg({
      metadata: {
        agent: true,
        reasoning: "folded",
        activity: [{ id: "a", label: "Done", status: "done" }],
      },
    });
    expect(resolveAgentExtras(persisted, true)).toEqual({
      reasoning: "folded",
      activity: [{ id: "a", label: "Done", status: "done" }],
      streaming: false,
    });
    // The gateway's activity schema requires an id; items without one are not activity.
    const idless = makeMsg({
      metadata: { agent: true, activity: [{ label: "Done", status: "done" }] },
    });
    expect(resolveAgentExtras(idless, true)).toBeNull();

    expect(resolveAgentExtras(makeMsg(), true)).toBeNull();
    expect(resolveAgentExtras(persisted, false)).toBeNull();
  });
});
