import { describe, expect, it } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import type { Participant } from "../types/channel";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

describe("participant.joined", () => {
  it("hands subscribers the participant as the gateway stored it", () => {
    const transport = new StubTransport();
    const client = new ChatClientImpl(
      transport,
      "http://gw",
      async () => "token",
      memoryStorage().storage,
    );
    const joined: Array<[string, Participant]> = [];
    client.onParticipantJoined((channelId, participant) =>
      joined.push([channelId, participant]),
    );
    transport.emit({
      type: "participant.joined",
      channel_id: "ch",
      user_id: "agent-eve",
      role: "agent",
      joined_at: "2026-10-01T09:30:00.000Z",
      metadata: { agent: true, title: "Assistant" },
    });
    expect(joined).toEqual([
      [
        "ch",
        {
          userId: "agent-eve",
          role: "agent",
          metadata: { agent: true, title: "Assistant" },
          joinedAt: "2026-10-01T09:30:00.000Z",
          leftAt: undefined,
          isOnline: false,
          presenceKnown: false,
          isAgent: true,
        },
      ],
    ]);
  });
});
