import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { adminHeaders, adminPath, provisionApiKey } from "./helpers/admin-auth";
import {
  createFixturePool,
  DATABASE_URL,
  resetDatabase,
} from "./helpers/database";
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
  setPassword,
  setPasswordLinkToken,
  signedInOperator,
  signIn,
} from "./helpers/operators";

const OWNER = "owner@example.com";
const PUBLIC_URL = "https://kithwire.example.com";
const pool = createFixturePool();
const running: TestGateway[] = [];

const start = async (console: TestGateway["config"]["console"]) => {
  const gateway = await startTestGateway({ console });
  running.push(gateway);
  return gateway;
};
const stopAll = async () => {
  await Promise.all(running.splice(0).map((gateway) => gateway.stop()));
};

beforeEach(async () => {
  await stopAll();
  await resetDatabase();
});
afterAll(async () => {
  await stopAll();
  await pool.end();
});

const owners = async () =>
  (
    await pool.query(
      "SELECT id, email FROM operators WHERE is_owner ORDER BY email",
    )
  ).rows as Array<{ id: string; email: string }>;

const withOwner = { ...TEST_CONSOLE, ownerEmail: OWNER, publicUrl: PUBLIC_URL };

// `pnpm operator:reset-password`, the one place a set-password link is shown.
const script = fileURLToPath(
  new URL("../scripts/operator-reset-password.ts", import.meta.url),
);
const run = (...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: {
      ...process.env,
      DATABASE_URL,
      CONSOLE_PUBLIC_URL: PUBLIC_URL,
    },
    encoding: "utf8",
  });
// The link is the command's last line of output, alone.
const linkOf = (result: ReturnType<typeof run>) =>
  new URL(result.stdout.trim().split("\n").at(-1)!);

// Every line the gateways logged, as one text.
const logged = (...gateways: ReadonlyArray<TestGateway>) =>
  gateways.map((gateway) => JSON.stringify(gateway.logs)).join("\n");
const passwordHints = (gateway: TestGateway) =>
  gateway.logs.filter((entry) =>
    JSON.stringify(entry["message"]).includes("has no password yet"),
  );
const verifications = async () =>
  (await pool.query("SELECT 1 FROM operator_verifications")).rowCount;

describe("Deployment owner bootstrap", () => {
  it("creates exactly one owner when two gateways start together, and makes no set-password token", async () => {
    const [first, second] = await Promise.all([
      start(withOwner),
      start(withOwner),
    ]);
    expect((await owners()).map((owner) => owner.email)).toEqual([OWNER]);
    // Nothing a log reader could use exists, in the logs or in the database.
    expect(await verifications()).toBe(0);
    expect(logged(first!, second!)).not.toMatch(/token=|set-password\//);
    for (const gateway of [first!, second!]) {
      const [hint] = passwordHints(gateway);
      expect(passwordHints(gateway)).toHaveLength(1);
      expect(hint?.["level"]).toBe("WARN");
      expect(JSON.stringify(hint?.["message"])).toContain(
        `pnpm operator:reset-password ${OWNER}`,
      );
    }
  });

  it("keeps the owner's link out of every log line, from the command that prints it to the sign-in it allows", async () => {
    const first = await start(withOwner);
    const second = await start(withOwner);
    const issued = run(OWNER);
    expect(issued.status, issued.stderr).toBe(0);
    const link = linkOf(issued);
    const token = setPasswordLinkToken(link);
    expect(token.length).toBeGreaterThanOrEqual(43);

    // The Operator opens the link: the browser requests the page without the
    // fragment, so the token is in nothing the gateway (or a proxy) receives
    // until the page posts it. Then a password is set and the owner signs in.
    const page = await fetch(`${first.httpUrl}${link.pathname}${link.search}`, {
      redirect: "manual",
    });
    await page.arrayBuffer();
    expect((await setPassword(first, token)).status).toBe(200);
    expect((await setPassword(second, token)).status).toBe(400);
    const signedIn = await signIn(second, OWNER);
    expect(signedIn.status).toBe(200);
    const me = await consoleFetch(
      first,
      cookieOf(signedIn),
      "GET",
      "/admin/v1/me",
    );
    expect(await me.json()).toMatchObject({ email: OWNER, is_owner: true });

    const everything = logged(first, second);
    expect(everything).not.toContain(token);
    expect(everything).not.toContain(encodeURIComponent(token));
    expect(everything).not.toMatch(/token=/);

    // With a password set, the next start has nothing to say.
    const later = await start(withOwner);
    expect(passwordHints(later)).toEqual([]);
  }, 30_000);

  it("creates no owner when one exists, or without KITHWIRE_OWNER_EMAIL", async () => {
    const existing = await insertOperator(pool, {
      email: "first@example.com",
      isOwner: true,
    });
    const gateway = await start(withOwner);
    expect((await owners()).map((owner) => owner.email)).toEqual([
      "first@example.com",
    ]);
    // The existing owner has never set a password: startup says so, and
    // leaves the link it already holds alone.
    expect(JSON.stringify(passwordHints(gateway))).toContain(
      "operator:reset-password first@example.com",
    );
    expect(await verifications()).toBe(1);
    expect((await setPassword(gateway, existing.token)).status).toBe(200);

    await stopAll();
    await resetDatabase();
    const ownerless = await start(TEST_CONSOLE);
    expect(await owners()).toEqual([]);
    expect(passwordHints(ownerless)).toEqual([]);
  });

  it("promotes an existing Operator with the owner's email", async () => {
    const existing = await insertOperator(pool, { email: OWNER });
    const gateway = await start(withOwner);
    expect(await owners()).toEqual([{ id: existing.id, email: OWNER }]);
    expect(passwordHints(gateway)).toHaveLength(1);
  });
});

describe("pnpm operator:reset-password", () => {
  it("prints a fresh single-use link for an Operator", async () => {
    const gateway = await start(TEST_CONSOLE);
    const operator = await insertOperator(pool, { email: "cli@example.com" });
    const result = run("CLI@example.com");
    expect(result.status, result.stderr).toBe(0);
    const link = linkOf(result);
    expect(link.origin + link.pathname).toBe(
      `${PUBLIC_URL}/console/set-password/`,
    );
    expect(link.search).toBe("");
    const token = setPasswordLinkToken(link);
    expect(token).not.toBe(operator.token);
    const { rows } = await pool.query(
      "SELECT EXTRACT(EPOCH FROM expires_at - NOW()) AS seconds FROM operator_verifications",
    );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].seconds)).toBeGreaterThan(24 * 3600 - 60);
    expect(Number(rows[0].seconds)).toBeLessThanOrEqual(24 * 3600);
    expect((await setPassword(gateway, token)).status).toBe(200);
    expect((await setPassword(gateway, token)).status).toBe(400);
    expect((await signIn(gateway, "cli@example.com")).status).toBe(200);
  }, 30_000);

  it("fails for an unknown email", () => {
    const result = run("nobody@example.com");
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(
      "No Operator has the email",
    );
    expect(result.stdout).not.toContain("/console/set-password");
  }, 30_000);
});

describe("CONSOLE_ENABLED=false", () => {
  it("serves no /api/auth and accepts API keys only", async () => {
    const enabled = await start(TEST_CONSOLE);
    const operator = await signedInOperator(enabled, pool, { isOwner: true });
    const gateway = await start({ enabled: false });
    const signInResponse = await fetch(
      `${gateway.httpUrl}/api/auth/sign-in/email`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: TEST_CONSOLE_ORIGIN,
        },
        body: JSON.stringify({
          email: operator.email,
          password: "x".repeat(10),
        }),
      },
    );
    expect(signInResponse.status).toBe(404);
    const policy = adminPath("default", "/policy");
    const key = await provisionApiKey("default");
    expect(
      (
        await fetch(gateway.httpUrl + policy, {
          headers: adminHeaders(key.secret),
        })
      ).status,
    ).toBe(200);
    const cookieOnly = await consoleFetch(
      gateway,
      operator.cookie,
      "GET",
      policy,
    );
    expect(cookieOnly.status).toBe(401);
    expect(
      (await consoleFetch(gateway, operator.cookie, "GET", "/admin/v1/me"))
        .status,
    ).toBe(401);
  });
});
