import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type { Connection } from "../src/ws/connection";
import { PendingCapabilities } from "../src/ws/pending-capabilities";

const socket = (id: string): Connection => ({
  id,
  userId: id,
  principal: {
    applicationId: "alpha",
    userId: id,
    sessionId: id,
    expiresAt: Number.MAX_SAFE_INTEGER,
  },
  send: () => Effect.void,
  sendEncoded: () => Effect.void,
  close: () => Effect.void,
});

describe("pending capability refreshes", () => {
  it("coalesces joins into one refresh of the joined sockets", () => {
    const [a, b] = [socket("a"), socket("b")];
    const pending = new PendingCapabilities();
    pending.joined("alpha", "c1", [a]);
    pending.joined("alpha", "c2", [b]);

    expect(pending.drain()).toEqual([
      ["alpha", { channels: new Set(["c1", "c2"]), targets: new Set([a, b]) }],
    ]);
    expect(pending.drain()).toEqual([]);
  });

  it("widens to every socket once authority changes, and to every channel without one", () => {
    const pending = new PendingCapabilities();
    pending.joined("alpha", "c1", [socket("a")]);
    pending.invalidated("alpha", "c2");
    pending.invalidated("beta");

    expect(pending.drain()).toEqual([
      ["alpha", { channels: new Set(["c1", "c2"]), targets: undefined }],
      ["beta", { channels: undefined, targets: undefined }],
    ]);
  });

  it("forgets closed sockets and scopes nobody connected is in", () => {
    const [open, closed] = [socket("open"), socket("closed")];
    const pending = new PendingCapabilities();
    pending.joined("alpha", "kept", [open, closed]);
    pending.joined("alpha", "empty", []);
    pending.invalidated("gone");

    pending.prune(
      (s) => s === open,
      (app, channel) => app === "alpha" && channel !== "empty",
    );

    expect(pending.drain()).toEqual([
      ["alpha", { channels: new Set(["kept"]), targets: new Set([open]) }],
    ]);
  });
});
