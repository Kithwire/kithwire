import { describe, expect, it } from "vitest";
import { classifyStoredSession, websocketUrl } from "../client/session";
import { memoryStorage } from "./support/memory-storage";

describe("websocketUrl", () => {
  it.each([
    ["http://gw:3100", "ws://gw:3100/ws"],
    ["https://gw.example", "wss://gw.example/ws"],
    // A base under a reverse-proxy prefix keeps it, as REST requests do.
    ["https://gw.example/kithwire/", "wss://gw.example/kithwire/ws"],
    ["http://gw:3100/", "ws://gw:3100/ws"],
  ])("maps %s to %s", (baseUrl, url) => {
    expect(websocketUrl(baseUrl)).toBe(url);
  });
});

describe("classifyStoredSession", () => {
  const now = 1_000_000;
  const stored = (meta: unknown) =>
    memoryStorage({ kithwire_meta: JSON.stringify(meta) }).storage;

  it.each([
    ["no record", memoryStorage().storage, "absent"],
    [
      "the same recent identity",
      stored({ scope: "a", lastSyncTimestamp: now }),
      "reusable",
    ],
    [
      "another identity",
      stored({ scope: "b", lastSyncTimestamp: now }),
      "discard",
    ],
    [
      "a stale record",
      stored({ scope: "a", lastSyncTimestamp: now - 101 }),
      "discard",
    ],
    [
      "a record without an identity",
      stored({ lastSyncTimestamp: now }),
      "discard",
    ],
    [
      "a record an earlier version wrote",
      stored({ userId: "a", lastSyncTimestamp: now }),
      "discard",
    ],
    [
      "unreadable JSON",
      memoryStorage({ kithwire_meta: "{" }).storage,
      "discard",
    ],
    [
      "a timestamp no clock reaches",
      stored({ scope: "a", lastSyncTimestamp: 1e300 }),
      "discard",
    ],
    [
      "a timestamp that is not an integer",
      stored({ scope: "a", lastSyncTimestamp: now - 0.5 }),
      "discard",
    ],
  ])("classifies %s", (_, storage, expected) => {
    expect(classifyStoredSession(storage, "a", now, 100)).toBe(expected);
  });
});
