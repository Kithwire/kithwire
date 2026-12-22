import { describe, expect, it } from "vitest";
import { parseActionOptions } from "../cards/action-options";
import { CardRegistry } from "../cards/card-registry";
import {
  buildCardRenderProps,
  CardActionError,
} from "../cards/card-render-props";
import { isVisibleTo } from "../cards/visibility";
import type { Message } from "../types/message";

function makeCard(overrides: Partial<Message> = {}): Message {
  return {
    id: 42,
    channelId: "ch-1",
    senderId: "agent",
    type: "custom",
    customType: "action_card",
    content: "Pick one",
    metadata: {},
    clientMsgId: "c-42",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

/** Records the Card Actions it is asked to send, as the gateway would see them. */
function recordingClient() {
  const sent: Array<{ messageId: number; action: string; data: unknown }> = [];
  return {
    sent,
    client: {
      sendCardAction: async (
        _channelId: string,
        messageId: number,
        action: string,
        data: Record<string, unknown>,
      ) => {
        sent.push({ messageId, action, data });
      },
    },
  };
}

describe("isVisibleTo", () => {
  it("shows a message without visible_to to everyone", () => {
    expect(isVisibleTo(makeCard(), undefined)).toBe(true);
  });

  it("shows a targeted message only to the listed users", () => {
    const card = makeCard({ metadata: { visible_to: ["u1"] } });
    expect(isVisibleTo(card, "u1")).toBe(true);
    expect(isVisibleTo(card, "u2")).toBe(false);
    expect(isVisibleTo(card, undefined)).toBe(false);
  });

  it.each([["u1", 2], "u1", null])(
    "ignores a malformed visible_to (%j)",
    (visibleTo) => {
      expect(
        isVisibleTo(makeCard({ metadata: { visible_to: visibleTo } }), "u2"),
      ).toBe(true);
    },
  );
});

describe("CardRegistry", () => {
  it("never answers a custom message with a renderer under a reserved Agent key", () => {
    const registry = new CardRegistry<string>({
      "agent.reasoning": "reasoning",
      "agent.activity": "activity",
      poll: "poll",
    });
    expect(registry.cardFor("agent.reasoning")).toBeUndefined();
    expect(registry.cardFor("agent.activity")).toBeUndefined();
    expect(registry.cardFor("poll")).toBe("poll");
    expect(registry.get("agent.reasoning")).toBe("reasoning");
  });

  it("returns the renderer registered for a type", () => {
    const registry = new CardRegistry({ link: "link-renderer" });
    registry.register("action", "action-renderer");
    expect(registry.get("link")).toBe("link-renderer");
    expect(registry.get("action")).toBe("action-renderer");
    expect(registry.has("missing")).toBe(false);
  });

  it("answers from its fallback for the types it does not name itself", () => {
    const provider = new CardRegistry({ link: "provider-link", poll: "poll" });
    const channel = new CardRegistry({ link: "channel-link" }, provider);
    expect(channel.get("link")).toBe("channel-link");
    expect(channel.get("poll")).toBe("poll");
    expect(channel.has("poll")).toBe(true);
    expect(channel.has("missing")).toBe(false);
    expect(provider.get("link")).toBe("provider-link");
  });
});

describe("buildCardRenderProps", () => {
  it("sends the action for the card and resolves on acknowledgement", async () => {
    const gateway = recordingClient();
    const props = buildCardRenderProps({
      message: makeCard(),
      customType: "action_card",
      client: gateway.client,
      currentUserId: "u1",
    });
    await props.onAction("accept", { slot: 1 });
    expect(gateway.sent).toEqual([
      { messageId: 42, action: "accept", data: { slot: 1 } },
    ]);
    expect(props.customType).toBe("action_card");
  });

  it("refuses an action on a card that has no server id yet", async () => {
    const props = buildCardRenderProps({
      message: makeCard({ id: 0 }),
      customType: "action_card",
      client: recordingClient().client,
    });
    await expect(props.onAction("accept")).rejects.toEqual(
      new CardActionError("not_sent"),
    );
  });

  it("says the sender is an Agent only when told so, whatever the message claims", () => {
    const claiming = makeCard({ metadata: { agent: true } });
    expect(
      buildCardRenderProps({ message: claiming, customType: "action_card" })
        .senderIsAgent,
    ).toBe(false);
    expect(
      buildCardRenderProps({
        message: makeCard(),
        customType: "action_card",
        senderIsAgent: true,
      }).senderIsAgent,
    ).toBe(true);
  });

  it("refuses an action without a client", async () => {
    const props = buildCardRenderProps({
      message: makeCard(),
      customType: "action_card",
    });
    await expect(props.onAction("accept")).rejects.toMatchObject({
      reason: "not_connected",
    });
  });
});

describe("parseActionOptions", () => {
  it("keeps well-formed options in order", () => {
    expect(
      parseActionOptions({
        actions: [
          { id: "a", label: "A" },
          { id: 1, label: "bad" },
          null,
          { id: "b", label: "B" },
        ],
      }),
    ).toEqual([
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ]);
  });

  it("offers a repeated id once, keeping its first option", () => {
    expect(
      parseActionOptions({
        actions: [
          { id: "approve", label: "Approve" },
          { id: "approve", label: "Again" },
        ],
      }),
    ).toEqual([{ id: "approve", label: "Approve" }]);
  });

  it("returns no options when actions is not an array", () => {
    expect(parseActionOptions({ actions: "a" })).toEqual([]);
  });
});
