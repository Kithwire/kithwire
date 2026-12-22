import { describe, expect, it } from "vitest";
import { createSeedDirectory, parsePublicSeed } from "../seed";

/** What `pnpm seed` writes to the private `seed-output.json`. */
function makeSeedOutput(overrides: Record<string, unknown> = {}) {
  return {
    applicationId: "demo",
    users: [
      { id: "alice", displayName: "Alice", token: "alice-session" },
      { id: "bob", displayName: "Bob", token: "bob-session" },
    ],
    agent: { userId: "agent-eve", displayName: "Eve", token: "agent-session" },
    channels: [{ id: "c1", name: "Demo", type: "group" }],
    gatewayUrl: "http://localhost:3100",
    tokenBackendUrl: "http://localhost:3001",
    ...overrides,
  };
}

describe("parsePublicSeed", () => {
  it("keeps identities, channels and endpoints but no session token", () => {
    const seed = parsePublicSeed(makeSeedOutput());
    expect(seed.users).toEqual([
      { id: "alice", displayName: "Alice" },
      { id: "bob", displayName: "Bob" },
    ]);
    expect(seed.agent).toEqual({ userId: "agent-eve", displayName: "Eve" });
    expect(JSON.stringify(seed)).not.toMatch(/session|token"/);
  });

  it("rejects a seed without the Agent or a token backend", () => {
    const { agent: _agent, ...withoutAgent } = makeSeedOutput();
    expect(() => parsePublicSeed(withoutAgent)).toThrow(/seed.agent/);
    expect(() =>
      parsePublicSeed(makeSeedOutput({ tokenBackendUrl: "" })),
    ).toThrow(/tokenBackendUrl/);
  });
});

describe("createSeedDirectory", () => {
  const directory = createSeedDirectory(parsePublicSeed(makeSeedOutput()));

  it("findUser offers humans only, so the Agent is never a sign-in choice", () => {
    expect(directory.findUser("alice")?.displayName).toBe("Alice");
    expect(directory.findUser("agent-eve")).toBeNull();
  });

  it("findParticipant resolves the Agent's display identity as well as humans'", () => {
    expect(directory.findParticipant("bob")).toEqual({
      id: "bob",
      displayName: "Bob",
    });
    expect(directory.findParticipant("agent-eve")).toEqual({
      id: "agent-eve",
      displayName: "Eve",
    });
    expect(directory.findParticipant("stranger")).toBeNull();
    expect(directory.findParticipant(null)).toBeNull();
  });

  it("findChannel looks channels up by id", () => {
    expect(directory.findChannel("c1")?.name).toBe("Demo");
    expect(directory.findChannel("c2")).toBeNull();
  });
});
