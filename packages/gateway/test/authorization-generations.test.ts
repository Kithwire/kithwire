import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { AuthorizationGenerations } from "../src/ws/authorization-generations";
import type { Connection } from "../src/ws/connection";
import { ConnectionRegistry } from "../src/ws/connection-registry";

const APP = "generations-app";
const SOCKETS = 1000;

// Counts how often a channel is checked for listeners.
class CountingRegistry extends ConnectionRegistry {
  checks = 0;
  override hasChannelRecipients(channelId: string, applicationId: string) {
    this.checks++;
    return super.hasChannelRecipients(channelId, applicationId);
  }
}

const socket = (n: number): Connection => ({
  id: `connection-${n}`,
  userId: `user-${n}`,
  principal: {
    applicationId: APP,
    userId: `user-${n}`,
    sessionId: `session-${n}`,
    expiresAt: Number.MAX_SAFE_INTEGER,
  },
  send: () => Effect.void,
  sendEncoded: () => Effect.void,
  close: () => Effect.void,
});

// Each socket alone in a channel whose authorization generation is tracked.
const connected = () => {
  const registry = new CountingRegistry();
  const generations = new AuthorizationGenerations(registry);
  const sockets = Array.from({ length: SOCKETS }, (_, n) => socket(n));
  for (const [n, connection] of sockets.entries()) {
    registry.add(connection, [`channel-${n}`]);
    generations.add(connection);
    generations.invalidate(APP, `channel-${n}`);
  }
  const remove = (connection: Connection) => {
    const heard = registry.channelsOf(connection);
    registry.remove(connection);
    generations.remove(connection, heard);
  };
  return { registry, generations, sockets, remove };
};

// Found by profiling a 10,000-socket connect storm: every socket that went
// checked every channel of its application, so a mass disconnect was
// quadratic and held the event loop for seconds.
describe("authorization generations", () => {
  it("checks only the channels a removed socket heard", () => {
    const { registry, sockets, remove } = connected();
    registry.checks = 0;

    remove(sockets[0]!);

    expect(registry.checks).toBe(1);
  });

  it("forgets the channel of a removed socket and keeps the others'", () => {
    const { generations, sockets, remove } = connected();

    remove(sockets[0]!);

    expect(generations.invalidate(APP, "channel-0")).toBe(false);
    expect(generations.invalidate(APP, "channel-1")).toBe(true);
  });
});
