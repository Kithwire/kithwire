import { describe, expect, it } from "vitest";
import { nextConnectionState } from "../client/connection-state";

describe("nextConnectionState", () => {
  it.each([
    ["disconnected", "connect", "connecting"],
    ["unauthorized", "connect", "connecting"],
    ["connecting", "open", "connected"],
    ["connecting", "drop", "reconnecting"],
    ["connected", "drop", "reconnecting"],
    ["connected", "connect", "connecting"],
    ["reconnecting", "connect", "reconnecting"],
    ["reconnecting", "open", "connected"],
    ["connected", "refresh", "reconnecting"],
    ["reconnecting", "authRejected", "unauthorized"],
    ["connecting", "disconnect", "disconnected"],
    ["unauthorized", "disconnect", "disconnected"],
  ] as const)("goes %s → %s on %s", (state, event, expected) => {
    expect(nextConnectionState(state, event)).toBe(expected);
  });

  it.each([
    ["disconnected", "open"],
    ["disconnected", "drop"],
    ["unauthorized", "drop"],
    ["unauthorized", "open"],
  ] as const)("stays %s on %s", (state, event) => {
    expect(nextConnectionState(state, event)).toBe(state);
  });
});
