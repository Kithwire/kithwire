import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type ConnectionEvent,
  nextConnectionState,
} from "../client/connection-state";
import {
  type MessageStateEvent,
  nextMessageState,
} from "../client/message-state";
import type { ConnectionState } from "../transport/types";
import type { SendingStatus } from "../types/message";
import { fuzzParameters, fuzzTimeout } from "../testing";

const CONNECTION_STATES: ConnectionState[] = [
  "connecting",
  "connected",
  "reconnecting",
  "disconnected",
  "unauthorized",
];
const SENDING_STATUSES: SendingStatus[] = ["pending", "sent", "failed"];
const PROTOTYPE_KEYS = [
  "constructor",
  "__proto__",
  "toString",
  "valueOf",
  "hasOwnProperty",
];

// Events arrive typed, but the tables are plain objects: any string a caller
// smuggles in must not reach Object.prototype.
const anyEvent = fc.oneof(
  fc.constantFrom(
    "connect",
    "open",
    "drop",
    "refresh",
    "authRejected",
    "disconnect",
    "ack",
    "timeout",
    "retry",
    ...PROTOTYPE_KEYS,
  ),
  fc.string(),
);

describe("nextConnectionState", () => {
  it(
    "is total: any state and any string give a connection state",
    () => {
      fc.assert(
        fc.property(
          fc.constantFrom(...CONNECTION_STATES),
          anyEvent,
          (state, event) => {
            const next = nextConnectionState(state, event as ConnectionEvent);
            expect(CONNECTION_STATES).toContain(next);
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "only enters connected on open",
    () => {
      fc.assert(
        fc.property(
          fc.constantFrom(...CONNECTION_STATES),
          anyEvent,
          (state, event) => {
            const next = nextConnectionState(state, event as ConnectionEvent);
            if (next === "connected" && state !== "connected")
              expect(event).toBe("open");
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it.each(PROTOTYPE_KEYS)("keeps the state for the prototype key %s", (key) => {
    for (const state of CONNECTION_STATES)
      expect(nextConnectionState(state, key as ConnectionEvent)).toBe(state);
  });
});

describe("nextMessageState", () => {
  it(
    "is total, and sent absorbs every event",
    () => {
      fc.assert(
        fc.property(
          fc.constantFrom(...SENDING_STATUSES),
          anyEvent,
          (state, event) => {
            const next = nextMessageState(state, event as MessageStateEvent);
            expect(SENDING_STATUSES).toContain(next);
            if (state === "sent") expect(next).toBe("sent");
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it.each(PROTOTYPE_KEYS)(
    "keeps the status for the prototype key %s",
    (key) => {
      for (const state of SENDING_STATUSES)
        expect(nextMessageState(state, key as MessageStateEvent)).toBe(state);
    },
  );
});
