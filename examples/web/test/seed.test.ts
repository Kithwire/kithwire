import { afterEach, describe, expect, it, vi } from "vitest";

const SEED = {
  applicationId: "demo",
  users: [
    { id: "alice", displayName: "Alice" },
    { id: "bob", displayName: "Bob" },
  ],
  agent: { userId: "agent-eve", displayName: "Eve" },
  channels: [{ id: "c1", name: "Demo", type: "group" }],
  gatewayUrl: "http://localhost:3100",
  tokenBackendUrl: "http://localhost:3001",
};

// `app/seed.ts` reads the build-time env blob once at import, so each test
// stubs the env and imports a fresh module.
async function load(seed: object) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_KITHWIRE_SEED", JSON.stringify(seed));
  return import("../app/seed");
}

afterEach(() => vi.unstubAllEnvs());

describe("app seed", () => {
  it("exposes the embedded seed's humans and the Agent", async () => {
    const { findUser, findParticipant } = await load(SEED);
    expect(findUser("alice")?.displayName).toBe("Alice");
    expect(findParticipant("agent-eve")?.displayName).toBe("Eve");
  });

  it("refuses a seed written before the Agent existed instead of guessing", async () => {
    const { agent: _agent, ...legacy } = SEED;
    await expect(load(legacy)).rejects.toThrow(/Re-run `pnpm seed`/);
  });
});
