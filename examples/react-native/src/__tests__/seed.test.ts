import { describe, expect, it, vi } from "vitest";

// Metro bundles the JSON that `pnpm seed` writes; the test supplies its own.
vi.mock("../../../seed-public.json", () => ({
  default: {
    applicationId: "demo",
    users: [
      { id: "alice", displayName: "Alice" },
      { id: "bob", displayName: "Bob" },
    ],
    agent: { userId: "agent-eve", displayName: "Eve" },
    channels: [{ id: "c1", name: "Demo", type: "group" }],
    gatewayUrl: "http://localhost:3100",
    tokenBackendUrl: "http://localhost:3001",
  },
}));

import { findParticipant, findUser } from "../seed";

describe("app seed", () => {
  it("exposes the bundled seed's humans and the Agent", () => {
    expect(findUser("bob")?.displayName).toBe("Bob");
    expect(findUser("agent-eve")).toBeNull();
    expect(findParticipant("agent-eve")?.displayName).toBe("Eve");
  });
});
