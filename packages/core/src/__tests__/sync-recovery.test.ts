import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  syncRecoveryChannel,
  syncRecoveryReason,
} from "../protocol/sync-recovery";
import { fuzzParameters, fuzzTimeout } from "../testing";

describe("sync recovery close reasons", () => {
  it(
    "reads back the channel of every reason the gateway writes",
    () => {
      fc.assert(
        fc.property(fc.uuid(), (channelId) => {
          const reason = syncRecoveryReason(channelId.toUpperCase());
          expect(syncRecoveryChannel(reason)).toBe(channelId.toLowerCase());
          expect(new TextEncoder().encode(reason).length).toBeLessThanOrEqual(
            123,
          );
        }),
        fuzzParameters(200),
      );
    },
    fuzzTimeout(),
  );

  it.each([
    "sync:invalid",
    "sync:",
    "SYNC:11111111-1111-4111-8111-111111111111",
    "server_shutdown",
  ])("names no channel for %j", (reason) => {
    expect(syncRecoveryChannel(reason)).toBeUndefined();
  });
});
