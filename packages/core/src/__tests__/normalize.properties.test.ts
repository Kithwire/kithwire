import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { InvalidPayloadError } from "../client/errors";
import {
  normalizeMessage,
  normalizeMessageId,
  normalizeOptionalMessageId,
} from "../client/normalize";
import { MESSAGE_TYPES } from "../types/message";
import { fuzzParameters, fuzzTimeout } from "../testing";

// The gateway's id contract (packages/gateway/src/validation/schemas.ts):
// a number from 1 to 2^53 - 1, or a decimal string matching this pattern.
const GATEWAY_ID_STRING = /^[1-9][0-9]{0,14}$/;
const isGatewayId = (value: unknown) =>
  typeof value === "number"
    ? Number.isSafeInteger(value) && value >= 1
    : typeof value === "string" && GATEWAY_ID_STRING.test(value);

const accepts = (value: unknown) => {
  try {
    normalizeMessageId(value);
    return true;
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidPayloadError);
    return false;
  }
};

const idLikeString = fc.oneof(
  fc.stringMatching(/^[0-9]{1,17}$/),
  fc.constantFrom("0x10", "1e3", "", " 1", "1 ", "+1", "-1", "1.0", "０１"),
  fc.string(),
);
const idLikeNumber = fc.oneof(
  fc.integer(),
  fc.double(),
  fc.constantFrom(0, -0, 2 ** 53, Number.MAX_SAFE_INTEGER, Number.NaN),
);

describe("normalizeMessageId", () => {
  it(
    "round-trips every gateway id, number or decimal string",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 999_999_999_999_999 }), (id) => {
          expect(normalizeMessageId(id)).toBe(id);
          expect(normalizeMessageId(String(id))).toBe(id);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "accepts exactly what the gateway's id contract accepts",
    () => {
      fc.assert(
        fc.property(
          fc.oneof(idLikeString, idLikeNumber, fc.anything()),
          (value) => {
            expect(accepts(value)).toBe(isGatewayId(value));
          },
        ),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );

  it.each(["0", "007", "9007199254740991", 0])(
    "refuses %j, which the gateway never sends as an id",
    (value) => {
      expect(accepts(value)).toBe(false);
    },
  );

  it("treats only null and undefined as an absent optional id", () => {
    expect(normalizeOptionalMessageId(null)).toBeUndefined();
    expect(normalizeOptionalMessageId(undefined)).toBeUndefined();
    expect(() => normalizeOptionalMessageId("")).toThrow(InvalidPayloadError);
  });
});

describe("normalizeMessage", () => {
  it(
    "keeps the id, channel and type of every row with a valid id and type",
    () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
          fc.constantFrom(...MESSAGE_TYPES),
          fc.dictionary(fc.string(), fc.jsonValue()),
          (id, type, extra) => {
            const message = normalizeMessage({
              ...extra,
              id,
              type,
              channel_id: "ch",
              sender_id: "u",
              content: "",
              created_at: "2026-10-05T00:00:00Z",
            });
            expect(message).toMatchObject({ id, type, channelId: "ch" });
            expect(message.sendingStatus).toBe("sent");
          },
        ),
        fuzzParameters(200),
      );
    },
    fuzzTimeout(),
  );
});
