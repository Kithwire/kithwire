import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { adminHeaders, adminPath, provisionApiKey } from "./helpers/admin-auth";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { parseAddressRanges } from "../src/auth/operators/client-address";
import { generateSetPasswordToken } from "../src/auth/operators/set-password-token";
import {
  startTestGateway,
  TEST_CONSOLE,
  TEST_CONSOLE_ORIGIN,
  type TestGateway,
} from "./helpers/gateway";
import {
  consoleFetch,
  cookieOf,
  insertOperator,
  OPERATOR_PASSWORD,
  setPassword,
  setPasswordLinkToken,
  signedInOperator,
  signIn,
} from "./helpers/operators";
import { generateTestJWT } from "./helpers/jwt";

const pool = createFixturePool();
let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  await pool.query(
    "INSERT INTO applications (id,name) VALUES ('alpha','Alpha') ON CONFLICT (id) DO NOTHING",
  );
  gateway = await startTestGateway();
}, 15_000);
afterAll(async () => {
  await gateway.stop();
  await pool.end();
});

const policyPath = adminPath("alpha", "/policy");
const POLICY = { preset: "collaborative" };

describe("Console sign-in (Better Auth at /api/auth)", () => {
  it("signs an Operator in with an HTTP-only cookie that /admin/v1/me accepts", async () => {
    const operator = await insertOperator(pool, {
      roles: [{ application_id: "alpha", role: "viewer", content_read: true }],
    });
    expect((await setPassword(gateway, operator.token)).status).toBe(200);
    const response = await signIn(gateway, operator.email.toUpperCase());
    expect(response.status).toBe(200);
    const [setCookie] = response.headers.getSetCookie();
    expect(setCookie).toMatch(/^kithwire-console\.session_token=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const me = await consoleFetch(
      gateway,
      cookieOf(response),
      "GET",
      "/admin/v1/me",
    );
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      id: operator.id,
      email: operator.email,
      name: operator.email,
      is_owner: false,
      roles: [{ application_id: "alpha", role: "viewer", content_read: true }],
    });
  });

  it("refuses a wrong password and public sign-up", async () => {
    const operator = await insertOperator(pool);
    await setPassword(gateway, operator.token);
    expect(
      (await signIn(gateway, operator.email, "wrong password")).status,
    ).toBe(401);
    const signUp = await fetch(`${gateway.httpUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: TEST_CONSOLE_ORIGIN,
      },
      body: JSON.stringify({
        email: "stranger@example.com",
        password: OPERATOR_PASSWORD,
        name: "Stranger",
      }),
    });
    expect(signUp.status).toBeGreaterThanOrEqual(400);
    expect(signUp.headers.getSetCookie()).toEqual([]);
    const { rowCount } = await pool.query(
      "SELECT 1 FROM operators WHERE email = 'stranger@example.com'",
    );
    expect(rowCount).toBe(0);
  });

  it("accepts a set-password link once, and not after it expires", async () => {
    const operator = await insertOperator(pool);
    expect((await setPassword(gateway, operator.token)).status).toBe(200);
    expect(
      (await setPassword(gateway, operator.token, "another password")).status,
    ).toBe(400);
    expect((await signIn(gateway, operator.email)).status).toBe(200);
    expect(
      (await signIn(gateway, operator.email, "another password")).status,
    ).toBe(401);

    const expiring = await insertOperator(pool);
    await pool.query(
      "UPDATE operator_verifications SET expires_at = NOW() - INTERVAL '1 second' WHERE value = $1",
      [expiring.id],
    );
    expect((await setPassword(gateway, expiring.token)).status).toBe(400);
    expect((await signIn(gateway, expiring.email)).status).toBe(401);
  });

  it("keeps one set-password link per Operator: a newer link or a reset ends the older ones", async () => {
    const owner = await signedInOperator(gateway, pool, { isOwner: true });
    const operator = await insertOperator(pool);
    const resetLink = async () => {
      const response = await consoleFetch(
        gateway,
        owner.cookie,
        "POST",
        `/admin/v1/operators/${operator.id}/reset-link`,
      );
      expect(response.status).toBe(200);
      const { set_password_url } = (await response.json()) as {
        set_password_url: string;
      };
      return setPasswordLinkToken(set_password_url);
    };
    const newer = await resetLink();
    expect((await setPassword(gateway, operator.token)).status).toBe(400);
    expect((await setPassword(gateway, newer)).status).toBe(200);

    // Two links outstanding (as stored before this rule): a reset through
    // one ends the other.
    const older = await resetLink();
    const extra = generateSetPasswordToken();
    await pool.query(
      "INSERT INTO operator_verifications (id,identifier,value,expires_at) VALUES (gen_random_uuid()::text,$1,$2,NOW() + INTERVAL '1 day')",
      [extra.identifier, operator.id],
    );
    expect(
      (await setPassword(gateway, extra.token, "a newer password")).status,
    ).toBe(200);
    expect(
      (await setPassword(gateway, older, "an attacker's password")).status,
    ).toBe(400);
    expect(
      (await signIn(gateway, operator.email, "a newer password")).status,
    ).toBe(200);
  });

  it("ends a Console session at its expiry and at a password reset", async () => {
    const me = (cookie: string) =>
      consoleFetch(gateway, cookie, "GET", "/admin/v1/me");
    const expiring = await signedInOperator(gateway, pool);
    expect((await me(expiring.cookie)).status).toBe(200);
    await pool.query(
      "UPDATE operator_sessions SET expires_at = NOW() - INTERVAL '1 second' WHERE operator_id = $1",
      [expiring.id],
    );
    const expired = await me(expiring.cookie);
    expect(expired.status).toBe(401);
    expect(await expired.json()).toEqual({ error: "Invalid Console session" });

    const reset = await signedInOperator(gateway, pool);
    expect((await me(reset.cookie)).status).toBe(200);
    const token = generateSetPasswordToken();
    await pool.query(
      "INSERT INTO operator_verifications (id,identifier,value,expires_at) VALUES (gen_random_uuid()::text,$1,$2,NOW() + INTERVAL '1 day')",
      [token.identifier, reset.id],
    );
    expect(
      (await setPassword(gateway, token.token, "a reset password")).status,
    ).toBe(200);
    expect((await me(reset.cookie)).status).toBe(401);
    const again = await signIn(gateway, reset.email, "a reset password");
    expect(again.status).toBe(200);
    expect((await me(cookieOf(again))).status).toBe(200);
  });

  it("stores set-password tokens only as hashes and never serves the GET reset form", async () => {
    const operator = await insertOperator(pool);
    const { rows } = await pool.query(
      "SELECT identifier FROM operator_verifications WHERE value = $1",
      [operator.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].identifier).not.toContain(operator.token);
    const form = await fetch(
      `${gateway.httpUrl}/api/auth/reset-password/${operator.token}?callbackURL=/`,
      { redirect: "manual" },
    );
    expect(form.status).toBe(404);
    expect(JSON.stringify(gateway.logs)).not.toContain(operator.token);
  });

  it("refuses a body over the gateway's limit before Better Auth reads it", async () => {
    // The connection may be cut before the answer arrives (as on every
    // route): the server's log and its next answer are what is observed.
    await fetch(`${gateway.httpUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: TEST_CONSOLE_ORIGIN,
      },
      body: JSON.stringify({
        email: "a@example.com",
        password: "x".repeat(2 ** 21),
      }),
    }).catch(() => undefined);
    await expect
      .poll(() =>
        gateway.logs.some(
          (entry) =>
            entry["level"] === "WARN" &&
            entry["message"] === "Request body rejected",
        ),
      )
      .toBe(true);
    expect((await fetch(`${gateway.httpUrl}/health`)).status).toBe(200);
  });

  it("checks the Origin of cookie-carrying requests to its own routes", async () => {
    const { cookie } = await signedInOperator(gateway, pool);
    const signOut = (origin: string) =>
      fetch(`${gateway.httpUrl}/api/auth/sign-out`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: cookie,
        },
        body: "{}",
      });
    expect((await signOut("https://evil.example")).status).toBe(403);
    expect((await signOut(TEST_CONSOLE_ORIGIN)).status).toBe(200);
  });
});

describe("credentials stay on their own surfaces", () => {
  it("never accepts a Kithwire Session or API key at /api/auth", async () => {
    const key = await provisionApiKey("alpha");
    const session = await generateTestJWT("surface", "alpha");
    // The Session works where it belongs.
    const own = await fetch(`${gateway.httpUrl}/session`, {
      headers: { Authorization: `Bearer ${session}` },
    });
    expect(own.status).toBe(200);
    for (const credential of [key.secret, session]) {
      const response = await fetch(`${gateway.httpUrl}/api/auth/get-session`, {
        headers: { Authorization: `Bearer ${credential}` },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toBeNull();
    }
  });

  it("never accepts a Console session on client routes or /ws", async () => {
    const { cookie } = await signedInOperator(gateway, pool, { isOwner: true });
    const session = await fetch(`${gateway.httpUrl}/session`, {
      headers: { Cookie: cookie },
    });
    expect(session.status).toBe(401);
    const upgrade = await new Promise<number>((resolve) => {
      const socket = new WebSocket(gateway.wsUrl, ["kithwire"], {
        headers: { Cookie: cookie },
      });
      socket.on("unexpected-response", (_request, response) =>
        resolve(response.statusCode ?? 0),
      );
      socket.on("open", () => resolve(101));
      socket.on("error", () => undefined);
    });
    expect(upgrade).toBe(401);
  });

  it("refuses a request carrying both an API key and a Console session", async () => {
    const { cookie } = await signedInOperator(gateway, pool, { isOwner: true });
    const key = await provisionApiKey("alpha");
    const response = await fetch(gateway.httpUrl + policyPath, {
      headers: { ...adminHeaders(key.secret), Cookie: cookie },
    });
    expect(response.status).toBe(400);
  });

  it("answers 401 without any credential", async () => {
    const response = await fetch(gateway.httpUrl + policyPath);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required" });
    const forged = await consoleFetch(
      gateway,
      "kithwire-console.session_token=forged.value",
      "GET",
      policyPath,
    );
    expect(forged.status).toBe(401);
    expect(await forged.json()).toEqual({ error: "Invalid Console session" });
  });
});

describe("CSRF on every cookie-authenticated Admin API request", () => {
  // A cookie request with exactly `headers` besides the cookie.
  const withCookie = (
    target: TestGateway,
    cookie: string,
    method: string,
    headers: Record<string, string>,
  ) =>
    fetch(target.httpUrl + policyPath, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        ...headers,
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(POLICY) }),
    });

  it("needs the deployment's own or a trusted Origin for mutations; API keys skip the check", async () => {
    const { cookie } = await signedInOperator(gateway, pool, { isOwner: true });
    const put = (origin: string | null) =>
      consoleFetch(gateway, cookie, "PUT", policyPath, POLICY, origin);
    const missing = await put(null);
    expect(missing.status).toBe(403);
    expect(await missing.json()).toEqual({
      error: "Cross-origin request refused",
    });
    expect((await put("https://evil.example")).status).toBe(403);
    expect((await put("null")).status).toBe(403);
    expect((await put(TEST_CONSOLE_ORIGIN)).status).toBe(200);
    expect((await put(gateway.httpUrl)).status).toBe(200);
    const key = await provisionApiKey("alpha");
    const keyed = await fetch(gateway.httpUrl + policyPath, {
      method: "PUT",
      headers: adminHeaders(key.secret),
      body: JSON.stringify(POLICY),
    });
    expect(keyed.status).toBe(200);
    const refused = gateway.logs.filter(
      (entry) =>
        JSON.stringify(entry).includes("cross_origin") &&
        entry["message"] === "Admin authentication rejected",
    );
    expect(refused.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(gateway.logs)).not.toContain(cookie.split("=")[1]);
  });

  it("needs a same-origin signal on reads too, so a cross-site navigation cannot act as the Operator", async () => {
    const { cookie, id } = await signedInOperator(gateway, pool, {
      isOwner: true,
    });
    const get = (headers: Record<string, string>) =>
      withCookie(gateway, cookie, "GET", headers);
    const crossSite: ReadonlyArray<Record<string, string>> = [
      { Origin: "https://evil.example" },
      { "Sec-Fetch-Site": "cross-site" },
      { "Sec-Fetch-Site": "same-site" },
      { "Sec-Fetch-Site": "none" },
      { "Sec-Fetch-Site": "cross-site", "x-kithwire-console": "1" },
      {},
    ];
    for (const headers of crossSite)
      expect((await get(headers)).status, JSON.stringify(headers)).toBe(403);
    // The served Console's same-origin GET carries no Origin, only
    // Sec-Fetch-Site; the development Console's cross-origin one carries its
    // trusted Origin.
    expect((await get({ "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
    // Over plain http to a host other than localhost browsers send no
    // Sec-Fetch-Site; the Console's own header stands in.
    expect((await get({ "x-kithwire-console": "1" })).status).toBe(200);
    expect((await get({ Origin: TEST_CONSOLE_ORIGIN })).status).toBe(200);
    expect((await get({ Origin: gateway.httpUrl })).status).toBe(200);
    // Refusals before the session is proved are logged, not audited.
    const { rows } = await pool.query(
      "SELECT decision FROM audit_events WHERE actor_id = $1",
      [id],
    );
    expect(rows).toEqual([]);
  });

  it("compares the origin's scheme: http is not the origin of an https deployment", async () => {
    // Behind a trusted proxy that says the client used https.
    const proxied = await startTestGateway({
      console: {
        ...TEST_CONSOLE,
        trustedProxies: parseAddressRanges("127.0.0.1") ?? [],
      },
    });
    try {
      const { cookie } = await signedInOperator(gateway, pool, {
        isOwner: true,
      });
      const host = new URL(proxied.httpUrl).host;
      const viaProxy = (origin: string) =>
        withCookie(proxied, cookie, "PUT", {
          Origin: origin,
          "X-Forwarded-Proto": "https",
        });
      expect((await viaProxy(`http://${host}`)).status).toBe(403);
      expect((await viaProxy(`https://${host}`)).status).toBe(200);
      // An untrusted peer's X-Forwarded-Proto changes nothing.
      const direct = new URL(gateway.httpUrl).host;
      const unproxied = (origin: string) =>
        withCookie(gateway, cookie, "PUT", {
          Origin: origin,
          "X-Forwarded-Proto": "https",
        });
      expect((await unproxied(`https://${direct}`)).status).toBe(403);
      expect((await unproxied(`http://${direct}`)).status).toBe(200);
    } finally {
      await proxied.stop();
    }
  });

  it("allows credentialed CORS only from trusted Console origins", async () => {
    const preflight = (origin: string, path: string) =>
      fetch(gateway.httpUrl + path, {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "PUT",
          "Access-Control-Request-Headers": "content-type",
        },
      });
    for (const path of [policyPath, "/api/auth/sign-in/email"]) {
      const trusted = await preflight(TEST_CONSOLE_ORIGIN, path);
      expect(trusted.headers.get("access-control-allow-origin")).toBe(
        TEST_CONSOLE_ORIGIN,
      );
      expect(trusted.headers.get("access-control-allow-credentials")).toBe(
        "true",
      );
      // The test gateway reflects any origin on client routes (CORS_ORIGINS=*).
      const other = await preflight("https://evil.example", path);
      expect(other.headers.get("access-control-allow-origin")).toBeNull();
    }
    const client = await preflight("https://evil.example", "/session");
    expect(client.headers.get("access-control-allow-origin")).toBe(
      "https://evil.example",
    );
  });
});
