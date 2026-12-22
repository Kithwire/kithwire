import { describe, expect, it } from "vitest";
import {
  MAX_PENDING_REVOCATIONS,
  PendingRevocations,
} from "../src/ws/pending-revocations";

const principal = (sessionId: string, userId = "alice", app = "alpha") => ({
  applicationId: app,
  userId,
  sessionId,
  expiresAt: Number.MAX_SAFE_INTEGER,
});

describe("pending revocations", () => {
  it("revokes a notified session and every session of a notified user", () => {
    const pending = new PendingRevocations();
    pending.add({ sid: "s1" });
    pending.add({ app: "alpha", user_id: "bob" });

    const revoked = pending.drain();

    expect(revoked).not.toBe("sweep");
    const isRevoked = revoked as Exclude<typeof revoked, "sweep">;
    expect(isRevoked(principal("s1"))).toBe(true);
    expect(isRevoked(principal("s2", "bob"))).toBe(true);
    expect(isRevoked(principal("s3", "bob", "beta"))).toBe(false);
    expect(isRevoked(principal("s4"))).toBe(false);
  });

  it("starts empty again once drained", () => {
    const pending = new PendingRevocations();
    pending.add({ sid: "s1" });
    pending.drain();

    const revoked = pending.drain() as (p: unknown) => boolean;

    expect(revoked(principal("s1"))).toBe(false);
  });

  it("asks for one sweep instead of remembering more than the bound", () => {
    const pending = new PendingRevocations();
    for (let i = 0; i <= MAX_PENDING_REVOCATIONS; i++)
      pending.add({ sid: `s${i}` });

    expect(pending.drain()).toBe("sweep");
    expect(pending.drain()).not.toBe("sweep");
  });
});
