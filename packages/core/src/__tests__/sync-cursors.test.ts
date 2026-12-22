import { describe, expect, it } from "vitest";
import { buildSyncRequests, SyncCursors } from "../client/sync-cursors";

describe("SyncCursors", () => {
  it("keeps the newest id per channel", () => {
    const cursors = new SyncCursors();
    cursors.track("a", 5);
    cursors.track("a", 3);
    cursors.track("b", 1);
    expect(cursors.of("a")).toBe(5);
    expect(cursors.of("unknown")).toBe(0);
    expect([...cursors.snapshot()]).toEqual([
      ["a", 5],
      ["b", 1],
    ]);
  });
});

describe("buildSyncRequests", () => {
  it("lists recovering channels first and fully syncs untracked pending sends", () => {
    const requests = buildSyncRequests({
      cursors: new Map([
        ["tracked", 10],
        ["recovering", 7],
      ]),
      recovering: new Set(["recovering", "unseen-recovering"]),
      pendingSendChannels: ["tracked", "unseen-recovering", "unseen"],
    });
    expect(requests).toEqual([
      {
        type: "sync.request",
        channels: [
          { channel_id: "recovering", last_msg_id: 7 },
          { channel_id: "tracked", last_msg_id: 10 },
          { channel_id: "unseen", last_msg_id: 0 },
        ],
      },
    ]);
  });

  it("splits channels into batches of at most the batch size", () => {
    const cursors = new Map(
      Array.from({ length: 5 }, (_, index) => [`c${index}`, index + 1]),
    );
    const requests = buildSyncRequests(
      { cursors, recovering: new Set(), pendingSendChannels: [] },
      2,
    );
    expect(requests.map((request) => request.channels.length)).toEqual([
      2, 2, 1,
    ]);
    expect(requests.flatMap((request) => request.channels)).toHaveLength(5);
  });

  it("sends nothing when nothing is tracked or pending", () => {
    expect(
      buildSyncRequests({
        cursors: new Map(),
        recovering: new Set(["hinted"]),
        pendingSendChannels: [],
      }),
    ).toEqual([]);
  });
});
