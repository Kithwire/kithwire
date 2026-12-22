import { createHmac, randomBytes } from "node:crypto";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  API_KEY_PREFIX,
  apiKeyHash,
  generateApiKeySecret,
  isApiKeyFormat,
} from "../src/auth/api-key-secret";
import { compileSigningKeys, decodeSessionToken } from "../src/auth/keys";
import { CLIENT_ACTIONS, type ClientAction } from "@kithwire/chat-core";
import { authorize, capabilities, type Policy } from "../src/auth/policy";

// Made for this run: no accepted signing key is committed.
const KEY = randomBytes(32).toString("hex");
const OTHER_KEY = randomBytes(32).toString("hex");
const KEYS = compileSigningKeys({
  active: "k1",
  keys: { k1: KEY, k2: OTHER_KEY },
});
const NOW = 1_790_000_000;

interface Claims {
  app: unknown;
  sub: unknown;
  sid: unknown;
  iat: unknown;
  exp: unknown;
  iss: unknown;
  aud: unknown;
}
const validClaims = fc.record({
  app: fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,10}$/),
  sub: fc.stringMatching(/^[A-Za-z0-9._~@:+-]{1,20}$/),
  sid: fc.uuid({ version: 4 }),
  iat: fc.integer({ min: NOW - 3600, max: NOW }),
  exp: fc.integer({ min: NOW + 1, max: NOW + 86400 }),
  iss: fc.constant("kithwire"),
  aud: fc.constant("kithwire-client"),
});
interface Header {
  alg: string;
  kid?: unknown;
}

// A JWT with any header and claims, signed with HMAC-SHA256 by `key` unless
// the header names another algorithm.
const forge = (header: Header, claims: Partial<Claims>, key: string) => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ typ: "JWT", ...header })}.${encode(claims)}`;
  if (header.alg === "none") return `${body}.`;
  const hash = { HS256: "sha256", HS384: "sha384", HS512: "sha512" }[
    header.alg
  ];
  if (!hash) return `${body}.c2lnbmF0dXJl`;
  return `${body}.${createHmac(hash, key).update(body).digest("base64url")}`;
};

describe("decodeSessionToken", () => {
  it(
    "reads back every token Kithwire issues",
    () => {
      fc.assert(
        fc.property(validClaims, (claims) => {
          const token = forge({ alg: "HS256", kid: "k1" }, claims, KEY);
          expect(decodeSessionToken(token, KEYS, NOW)).toEqual({
            applicationId: claims.app,
            userId: claims.sub,
            sessionId: claims.sid,
            expiresAt: claims.exp * 1000,
          });
        }),
        fuzzParameters(200),
      );
    },
    fuzzTimeout(),
  );

  it(
    "refuses any algorithm but HS256 and any kid that is not an own key",
    () => {
      fc.assert(
        fc.property(
          validClaims,
          fc.constantFrom("none", "HS384", "HS512", "RS256", "hs256"),
          (claims, alg) => {
            const token = forge({ alg, kid: "k1" }, claims, KEY);
            expect(decodeSessionToken(token, KEYS, NOW)).toBeUndefined();
          },
        ),
        fuzzParameters(100),
      );
      fc.assert(
        fc.property(
          validClaims,
          fc.oneof(
            fc.constantFrom(
              "__proto__",
              "constructor",
              "toString",
              "hasOwnProperty",
              "",
              "K1",
            ),
            fc.string({ maxLength: 8 }),
            fc.constantFrom(1, null, ["k1"], { k1: true }),
          ),
          (claims, kid) => {
            fc.pre(kid !== "k1" && kid !== "k2");
            const token = forge({ alg: "HS256", kid }, claims, KEY);
            expect(decodeSessionToken(token, KEYS, NOW)).toBeUndefined();
          },
        ),
        fuzzParameters(200),
      );
    },
    fuzzTimeout(),
  );

  it(
    "refuses a token whose key, issuer, audience, session id or lifetime is wrong",
    () => {
      const wrong: Array<[keyof Claims, fc.Arbitrary<unknown>]> = [
        [
          "iss",
          fc.constantFrom("Kithwire", "kithwire ", "", ["kithwire"], undefined),
        ],
        [
          "aud",
          fc.constantFrom(
            "kithwire",
            "kithwire-client ",
            ["kithwire-client", "other"],
            ["other"],
            undefined,
          ),
        ],
        [
          "sid",
          fc.oneof(
            fc.string({ maxLength: 40 }),
            fc.constantFrom(undefined, 1, "not-a-uuid"),
          ),
        ],
        ["exp", fc.constantFrom(NOW, NOW - 1, "never", undefined)],
        ["sub", fc.constantFrom(undefined, 7, null)],
        ["app", fc.constantFrom(undefined, 7, null)],
      ];
      fc.assert(
        fc.property(
          validClaims,
          fc
            .constantFrom(...wrong)
            .chain(([field, values]) =>
              values.map((value) => ({ field, value })),
            ),
          (claims, { field, value }) => {
            fc.pre(
              !(
                field === "sid" &&
                typeof value === "string" &&
                /^[0-9a-f-]{36}$/i.test(value)
              ),
            );
            const token = forge(
              { alg: "HS256", kid: "k1" },
              { ...claims, [field]: value },
              KEY,
            );
            expect(decodeSessionToken(token, KEYS, NOW)).toBeUndefined();
          },
        ),
        fuzzParameters(300),
      );
      fc.assert(
        fc.property(validClaims, (claims) => {
          const signedByOther = forge(
            { alg: "HS256", kid: "k1" },
            claims,
            OTHER_KEY,
          );
          expect(decodeSessionToken(signedByOther, KEYS, NOW)).toBeUndefined();
        }),
        fuzzParameters(50),
      );
    },
    fuzzTimeout(),
  );
});

// Shrunk counterexamples of the properties above (seed 20261005).
describe("decodeSessionToken regressions", () => {
  const claims = {
    app: "a",
    sub: "~",
    sid: "00000000-0000-4000-8000-000000000000",
    iat: NOW - 3600,
    exp: NOW + 1,
    iss: "kithwire",
    aud: "kithwire-client",
  };
  it("accepts an overlapping rotation key and refuses it after removal", () => {
    const token = forge({ alg: "HS256", kid: "k2" }, claims, OTHER_KEY);
    expect(decodeSessionToken(token, KEYS, NOW)?.userId).toBe(claims.sub);
    const rotated = compileSigningKeys({ active: "k1", keys: { k1: KEY } });
    expect(decodeSessionToken(token, rotated, NOW)).toBeUndefined();
  });
  it('refuses a kid that is not a string, such as ["k1"]', () => {
    const token = forge({ alg: "HS256", kid: ["k1"] }, claims, KEY);
    expect(decodeSessionToken(token, KEYS, NOW)).toBeUndefined();
  });
  it("refuses an audience list that merely contains kithwire-client", () => {
    const token = forge(
      { alg: "HS256", kid: "k1" },
      { ...claims, aud: ["kithwire-client", "other"] },
      KEY,
    );
    expect(decodeSessionToken(token, KEYS, NOW)).toBeUndefined();
  });
});

const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

describe("API key secrets", () => {
  it(
    "match the kithwire_sk_ format, and any changed character changes the stored hash",
    () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 42 }),
          fc.integer({ min: 1, max: BASE64URL.length - 1 }),
          (position, shift) => {
            const { secret, hash, prefix } = generateApiKeySecret();
            expect(isApiKeyFormat(secret)).toBe(true);
            expect(prefix).toBe(secret.slice(0, API_KEY_PREFIX.length + 3));
            expect(hash).toBe(apiKeyHash(secret));
            expect(hash).not.toContain(secret.slice(API_KEY_PREFIX.length));
            const index = API_KEY_PREFIX.length + position;
            const changed =
              secret.slice(0, index) +
              BASE64URL[
                (BASE64URL.indexOf(secret[index]!) + shift) % BASE64URL.length
              ] +
              secret.slice(index + 1);
            expect(isApiKeyFormat(changed)).toBe(true);
            expect(apiKeyHash(changed)).not.toBe(hash);
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "refuse anything but the prefix and 43 base64url characters",
    () => {
      fc.assert(
        fc.property(fc.string({ maxLength: 80 }), (credential) => {
          expect(isApiKeyFormat(credential)).toBe(
            /^kithwire_sk_[A-Za-z0-9_-]{43}$/.test(credential),
          );
          expect(isApiKeyFormat(`kithwire_sk_${credential}`)).toBe(
            /^[A-Za-z0-9_-]{43}$/.test(credential),
          );
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});

const WRITES = CLIENT_ACTIONS.filter((action) => action !== "channel.read");
const policyArbitrary: fc.Arbitrary<Policy> = fc.record(
  {
    preset: fc.constantFrom("server_managed", "collaborative"),
    allow: fc.record(
      {
        member: fc.subarray([...CLIENT_ACTIONS]),
        admin: fc.subarray([...CLIENT_ACTIONS]),
      },
      { requiredKeys: [] },
    ),
    deny: fc.record(
      {
        member: fc.subarray([...CLIENT_ACTIONS]),
        admin: fc.subarray([...CLIENT_ACTIONS]),
      },
      { requiredKeys: [] },
    ),
  },
  { requiredKeys: ["preset"] },
);
const statusArbitrary = fc.constantFrom("active", "ended", "archived");

describe("channel policy", () => {
  it(
    "never lets a member do what an admin of the same policy may not, unless the policy says so",
    () => {
      fc.assert(
        fc.property(policyArbitrary, statusArbitrary, (policy, status) => {
          const member = capabilities(policy, false, status);
          const admin = capabilities(policy, true, status);
          for (const action of member)
            if (!admin.includes(action))
              // Only an explicit admin deny takes a member action away.
              expect(policy.deny?.admin ?? []).toContain(action);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  // Shrunk counterexample: a member allow left the admin without it.
  it("gives an admin what the policy allows members", () => {
    const policy: Policy = {
      preset: "server_managed",
      allow: { member: ["member.remove"] },
    };
    expect(capabilities(policy, true, "active")).toContain("member.remove");
  });

  it(
    "grants no write in an ended or archived channel",
    () => {
      fc.assert(
        fc.property(
          policyArbitrary,
          fc.boolean(),
          fc.constantFrom("ended", "archived"),
          fc.constantFrom(...WRITES),
          (policy, isAdmin, status, action: ClientAction) => {
            expect(capabilities(policy, isAdmin, status)).not.toContain(action);
            const decision = authorize(
              {
                applicationId: "app",
                userId: "u",
                sessionId: crypto.randomUUID(),
                expiresAt: Number.MAX_SAFE_INTEGER,
              },
              action,
              {
                applicationId: "app",
                policy,
                activeSession: true,
                exists: true,
                isMember: true,
                isAdmin,
                ownerId: "u",
                status,
              },
            );
            expect(decision.allowed).toBe(false);
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});
