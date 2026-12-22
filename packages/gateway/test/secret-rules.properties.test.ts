import fc from "fast-check";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import { describe, expect, it } from "vitest";
import {
  isPublishedSecret,
  MIN_DISTINCT_CHARACTERS,
  MIN_SECRET_BYTES,
  PUBLISHED_SECRETS,
  secretProblem,
} from "../src/auth/secret-rules";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const randomBytes = (length: number) =>
  // Unbiased: fast-check otherwise favours 0 and 255, which no generator of
  // secrets does.
  fc.noBias(fc.uint8Array({ minLength: length, maxLength: length }));

describe("secret rules", () => {
  it(
    "accept what `openssl rand` writes, in hex and in base64",
    () => {
      fc.assert(
        fc.property(randomBytes(32), (bytes) => {
          expect(secretProblem(hex(bytes))).toBeUndefined();
          expect(
            secretProblem(Buffer.from(bytes).toString("base64")),
          ).toBeUndefined();
        }),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );

  it(
    "refuse every published secret, in any case and inside any other text, without repeating it",
    () => {
      fc.assert(
        fc.property(
          fc.constantFrom(...PUBLISHED_SECRETS),
          randomBytes(16).map(hex),
          randomBytes(16).map(hex),
          fc.boolean(),
          (published, before, after, upper) => {
            const secret = `${before}${upper ? published.toUpperCase() : published}${after}`;
            expect(isPublishedSecret(secret)).toBe(true);
            const problem = secretProblem(secret);
            expect(problem).toMatch(/^is a placeholder published/);
            expect(problem?.toLowerCase()).not.toContain(published);
          },
        ),
        fuzzParameters(200),
      );
    },
    fuzzTimeout(),
  );

  it(
    "refuse any secret of fewer than the minimum of different characters, however long",
    () => {
      const alphabet = fc.uniqueArray(
        fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789"),
        { minLength: 1, maxLength: MIN_DISTINCT_CHARACTERS - 1 },
      );
      fc.assert(
        fc.property(
          alphabet.chain((characters) =>
            fc.string({
              unit: fc.constantFrom(...characters),
              minLength: MIN_SECRET_BYTES,
              maxLength: 200,
            }),
          ),
          (secret) => {
            fc.pre(!isPublishedSecret(secret));
            expect(secretProblem(secret)).toMatch(
              /^must contain at least 8 different characters/,
            );
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it("measure length in bytes, and report a short secret before its variety", () => {
    expect(secretProblem("abcdefgh")).toBe("must be at least 32 bytes");
    // 31 bytes of 31 different characters.
    expect(secretProblem("abcdefghijklmnopqrstuvwxyz01234")).toBe(
      "must be at least 32 bytes",
    );
    // Sixteen two-byte characters are 32 bytes.
    expect(secretProblem("àáâãäåæçèéêëìíîï")).toBeUndefined();
  });

  it("list only lowercase entries, so matching can ignore case", () => {
    for (const published of PUBLISHED_SECRETS)
      expect(published).toBe(published.toLowerCase());
  });
});
