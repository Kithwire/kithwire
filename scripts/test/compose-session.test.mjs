import assert from "node:assert/strict";
import test from "node:test";
import { issueComposeSession } from "./rustfs-compose-client.mjs";

test("temporary Compose sessions use a future Unix millisecond expiry", async () => {
  const now = 1_791_012_000_000;
  const token = await issueComposeSession(
    async (method, path, body) => {
      assert.equal(method, "POST");
      assert.equal(path, "/users/fixture/session-tokens");
      if (body.expires_at <= now) throw new Error("Session expired");
      assert.equal(body.expires_at, now + 60_000);
      return { token: "fixture", expires_at: body.expires_at };
    },
    "fixture",
    now,
  );
  assert.equal(token.expires_at, now + 60_000);
});
