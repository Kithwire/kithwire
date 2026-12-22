import { randomBytes, randomUUID } from "node:crypto";
import { Result } from "effect";
import { describe, expect, it } from "vitest";
import { SigningKeys } from "../src/auth/keys";
import { CLIENT_ACTIONS } from "@kithwire/chat-core";
import {
  authorize,
  capabilities,
  type SessionPrincipal,
} from "../src/auth/policy";
import { decodeSecretJson } from "../src/auth/secret-json";

// A key the secret rules accept, made for this run.
const STRONG_KEY = randomBytes(32).toString("hex");

const principal: SessionPrincipal = {
  userId: "a",
  applicationId: "alpha",
  sessionId: randomUUID(),
  expiresAt: Date.now() + 10000,
};

describe("policy and authentication primitives", () => {
  it("implements the complete preset matrix and deny precedence", () => {
    expect(capabilities({ preset: "server_managed" }, false)).toEqual([
      "channel.read",
      "channel.list",
      "message.send",
      "message.update_own",
      "message.delete_own",
    ]);
    // Per-channel capabilities (with status) must never emit application-scoped
    // `channel.list` so released 0.2.0 clients keep accepting channel responses.
    for (const status of ["active", "ended", "archived"] as const) {
      expect(
        capabilities({ preset: "server_managed" }, false, status),
      ).not.toContain("channel.list");
      expect(
        capabilities({ preset: "collaborative" }, true, status),
      ).not.toContain("channel.list");
    }
    expect(capabilities({ preset: "server_managed" }, false, "active")).toEqual(
      [
        "channel.read",
        "message.send",
        "message.update_own",
        "message.delete_own",
      ],
    );
    expect(capabilities({ preset: "server_managed" }, true)).toContain(
      "message.delete_any",
    );
    expect(capabilities({ preset: "collaborative" }, true)).toEqual([
      ...CLIENT_ACTIONS,
    ]);
    const resource = {
      applicationId: "alpha",
      policy: { preset: "collaborative" as const },
      activeSession: true,
      exists: true,
      isMember: true,
      isAdmin: false,
      ownerId: "a",
      status: "active" as const,
    };
    for (const action of CLIENT_ACTIONS)
      expect(authorize(principal, action, resource).allowed).toBe(
        capabilities(resource.policy, false, resource.status).includes(action),
      );
    expect(
      authorize(principal, "message.update_own", { ...resource, ownerId: "b" })
        .allowed,
    ).toBe(false);
    expect(
      authorize(principal, "message.send", { ...resource, status: "ended" })
        .allowed,
    ).toBe(false);
    expect(
      authorize(principal, "channel.list", {
        ...resource,
        isMember: false,
        status: undefined,
      }).allowed,
    ).toBe(true);
    expect(
      authorize(principal, "channel.list", {
        ...resource,
        policy: {
          preset: "server_managed",
          deny: { member: ["channel.list"] },
        },
        isMember: false,
        status: undefined,
      }).allowed,
    ).toBe(false);
    expect(
      capabilities(
        {
          preset: "collaborative",
          allow: { member: ["message.send"] },
          deny: { member: ["message.send"] },
        },
        false,
      ),
    ).not.toContain("message.send");
  });
  it("rejects malformed and short keys, naming where without their text", () => {
    expect(decodeSecretJson(SigningKeys, "SECRET bad JSON")).toEqual(
      Result.fail("is not valid JSON"),
    );
    expect(
      decodeSecretJson(
        SigningKeys,
        JSON.stringify({ active: "x", keys: { x: "SECRET-short" } }),
      ),
    ).toEqual(Result.fail("keys.x must be at least 32 bytes"));
    expect(
      decodeSecretJson(
        SigningKeys,
        JSON.stringify({ active: "y", keys: { x: STRONG_KEY } }),
      ),
    ).toEqual(Result.fail("the document must include the active kid's key"));
  });

  it("refuses published and patterned keys by the secret rules, without their text", () => {
    const refusal = (key: string) =>
      decodeSecretJson(
        SigningKeys,
        JSON.stringify({ active: "x", keys: { x: key } }),
      );
    expect(refusal("<generate-with-openssl-rand-hex-32>")).toEqual(
      Result.fail(
        "keys.x is a placeholder published in the Kithwire repository, not a secret: generate one with `openssl rand -hex 32`",
      ),
    );
    expect(refusal("x".repeat(32))).toEqual(
      Result.fail(
        "keys.x must contain at least 8 different characters: generate one with `openssl rand -hex 32`",
      ),
    );
    expect(Result.isSuccess(refusal(STRONG_KEY))).toBe(true);
  });

  it("refuses a signing key map with an empty kid", () => {
    const key = STRONG_KEY;
    expect(
      decodeSecretJson(
        SigningKeys,
        JSON.stringify({ active: "x", keys: { x: key, "": key } }),
      ),
    ).toEqual(Result.fail("keys has a key that is empty"));
  });
});
