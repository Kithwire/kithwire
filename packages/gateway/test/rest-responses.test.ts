import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import { startPostgresProxy } from "./helpers/tcp-proxy";

const USER = "responses-user";
let TOKEN: string;
const bearer = { Authorization: "" };
const ALLOWED_ORIGIN = "https://app.example";
const OTHER_ORIGIN = "https://elsewhere.example";
const MAX_BODY_BYTES = 1024 * 1024;

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  TOKEN = await generateTestJWT(USER);
  bearer.Authorization = `Bearer ${TOKEN}`;
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
});

describe("error responses", () => {
  it.each([
    [{}, "Invalid or inactive session"],
    [{ Authorization: "Bearer not-a-token" }, "Invalid or inactive session"],
  ])(
    "answers 401 with { error } for the credentials %j",
    async (headers, error) => {
      const response = await fetch(`${gateway.httpUrl}/channels`, {
        method: "POST",
        headers,
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error });
    },
  );

  it("keeps /health and /metrics public", async () => {
    const health = await fetch(`${gateway.httpUrl}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });
    const metrics = await fetch(`${gateway.httpUrl}/metrics`);
    expect(metrics.status).toBe(200);
    expect(metrics.headers.get("content-type")).toContain("text/plain");
  });

  it.each([
    ["without a token", {}],
    ["with a token", bearer],
  ])(
    "answers a route that does not exist %s with 404 and { error }",
    async (_, headers) => {
      const response = await fetch(`${gateway.httpUrl}/nowhere`, { headers });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Route not found" });
    },
  );

  it.each([
    ["PUT", "/channels"],
    ["DELETE", "/health"],
    ["POST", "/ws"],
  ])(
    "answers %s %s, a path with no such method, with 404 and { error }",
    async (method, path) => {
      const response = await fetch(`${gateway.httpUrl}${path}`, {
        method,
        headers: bearer,
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Route not found" });
    },
  );

  it("answers a plain GET /ws, which is no upgrade, with an empty 404", async () => {
    const response = await fetch(`${gateway.httpUrl}/ws`, { headers: bearer });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });

  it("names the part and the place of a request it cannot decode", async () => {
    const created = await createChannel(gateway.httpUrl, [
      { user_id: USER, role: "member" },
    ]);
    const response = await fetch(
      `${gateway.httpUrl}/channels/${created.id}/messages`,
      {
        method: "POST",
        headers: { ...bearer, "Content-Type": "application/json" },
        body: JSON.stringify({
          client_msg_id: crypto.randomUUID(),
          attachments: [{ storage_key: 1 }],
        }),
      },
    );
    expect(response.status).toBe(400);
    const { error } = (await response.json()) as { error: string };
    expect(error).toMatch(/payload/);
    expect(error).toMatch(/attachments/);
    expect(error).not.toContain("\n");
  });

  it("answers a body of another content type with 415 and { error }", async () => {
    const response = await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: { ...bearer, "Content-Type": "text/plain" },
      body: "hello",
    });
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  });

  it("refuses a body over 1 MiB without reading it, and keeps serving", async () => {
    // The connection may be cut before the answer arrives, so what is
    // observed is the server: it says so in its log, and nothing was stored.
    await fetch(`${gateway.httpUrl}/channels`, {
      method: "POST",
      headers: { ...bearer, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "x".repeat(MAX_BODY_BYTES) }),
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

  it("answers a failing handler with 500 and { error }, and logs it with its cause and request", async () => {
    const proxy = await startPostgresProxy();
    const broken = await startTestGateway({ databaseUrl: proxy.databaseUrl });
    try {
      const created = await createChannel(broken.httpUrl, [
        { user_id: USER, role: "member" },
      ]);
      await proxy.close();

      const response = await fetch(`${broken.httpUrl}/channels/${created.id}`, {
        headers: bearer,
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "Internal server error" });

      const failure = broken.logs.find(
        (entry) => entry["message"] === "Request failed",
      );
      expect(failure).toMatchObject({
        level: "ERROR",
        requestId: expect.any(String),
        userId: USER,
        cause: expect.any(String),
      });
    } finally {
      await broken.stop();
    }
  }, 30000);
});

describe("HEAD", () => {
  const MEMBER = "head-member";
  const OUTSIDER = "head-outsider";
  let channelId: string;

  const head = async (path: string, user?: string) =>
    fetch(`${gateway.httpUrl}${path}`, {
      method: "HEAD",
      headers: user
        ? { Authorization: `Bearer ${await generateTestJWT(user)}` }
        : {},
    });
  const get = async (path: string, user?: string) =>
    fetch(`${gateway.httpUrl}${path}`, {
      headers: user
        ? { Authorization: `Bearer ${await generateTestJWT(user)}` }
        : {},
    });

  beforeAll(async () => {
    channelId = (
      await createChannel(gateway.httpUrl, [
        { user_id: MEMBER, role: "member" },
      ])
    ).id;
  });

  it.each(["/health", "/metrics"])(
    "answers HEAD %s like GET, without a body",
    async (path) => {
      const response = await head(path);
      const expected = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(
        expected.headers.get("content-type"),
      );
      expect(await response.text()).toBe("");
    },
  );

  it.each(["", "/messages"])(
    "answers HEAD /channels/:id%s with GET's status for a member and for a stranger",
    async (suffix) => {
      const path = `/channels/${channelId}${suffix}`;
      const member = await head(path, MEMBER);
      expect(member.status).toBe(200);
      expect(await member.text()).toBe("");
      expect(member.status).toBe((await get(path, MEMBER)).status);

      const outsider = await head(path, OUTSIDER);
      expect(outsider.status).toBe(403);
      expect(outsider.status).toBe((await get(path, OUTSIDER)).status);
    },
  );

  it("answers HEAD on a route that does not exist with 404", async () => {
    const response = await head("/nowhere");
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });
});

describe("CORS", () => {
  const restricted = async () =>
    startTestGateway({ corsOrigins: [ALLOWED_ORIGIN] });

  const preflight = (gateway: TestGateway, path: string, origin: string) =>
    fetch(`${gateway.httpUrl}${path}`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });

  it.each([
    "/channels/aaaaaaaa-0000-4000-8000-000000000001/uploads",
    "/channels/aaaaaaaa-0000-4000-8000-000000000001/messages",
  ])("answers the preflight of an allowed origin to %s", async (path) => {
    const limited = await restricted();
    try {
      const response = await preflight(limited, path, ALLOWED_ORIGIN);
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe(
        ALLOWED_ORIGIN,
      );
      expect(response.headers.get("access-control-allow-credentials")).toBe(
        "true",
      );
      expect(response.headers.get("access-control-allow-methods")).toContain(
        "POST",
      );
      expect(response.headers.get("access-control-allow-headers")).toBe(
        "authorization,content-type",
      );
    } finally {
      await limited.stop();
    }
  });

  it.each(["PATCH", "DELETE"])(
    "lets an allowed origin send %s, which the SDK uses to edit and delete",
    async (method) => {
      const limited = await restricted();
      try {
        const response = await fetch(
          `${limited.httpUrl}/channels/aaaaaaaa-0000-4000-8000-000000000001/messages/1`,
          {
            method: "OPTIONS",
            headers: {
              Origin: ALLOWED_ORIGIN,
              "Access-Control-Request-Method": method,
              "Access-Control-Request-Headers": "authorization,content-type",
            },
          },
        );
        expect(response.status).toBe(204);
        expect(response.headers.get("access-control-allow-origin")).toBe(
          ALLOWED_ORIGIN,
        );
        expect(
          response.headers.get("access-control-allow-methods")?.split(", "),
        ).toContain(method);
      } finally {
        await limited.stop();
      }
    },
  );

  it("gives an origin that is not allowed no permission", async () => {
    const limited = await restricted();
    try {
      const response = await preflight(limited, "/channels", OTHER_ORIGIN);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      const actual = await fetch(`${limited.httpUrl}/health`, {
        headers: { Origin: OTHER_ORIGIN },
      });
      expect(actual.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await limited.stop();
    }
  });

  it("marks actual responses to an allowed origin, even errors", async () => {
    const limited = await restricted();
    try {
      const response = await fetch(`${limited.httpUrl}/channels`, {
        method: "POST",
        headers: { Origin: ALLOWED_ORIGIN },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("access-control-allow-origin")).toBe(
        ALLOWED_ORIGIN,
      );
    } finally {
      await limited.stop();
    }
  });

  it("marks the 404 of a route that does not exist for an allowed origin", async () => {
    const limited = await restricted();
    try {
      const response = await fetch(`${limited.httpUrl}/nowhere`, {
        headers: { Origin: ALLOWED_ORIGIN },
      });
      expect(response.status).toBe(404);
      expect(response.headers.get("access-control-allow-origin")).toBe(
        ALLOWED_ORIGIN,
      );
    } finally {
      await limited.stop();
    }
  });

  it("reflects any origin when every origin is allowed", async () => {
    const response = await preflight(gateway, "/channels", OTHER_ORIGIN);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      OTHER_ORIGIN,
    );
  });
});

describe("request logs", () => {
  it("carry the user of a valid token and request id, and never the token", async () => {
    await createChannel(gateway.httpUrl, [{ user_id: USER, role: "member" }]);
    await fetch(`${gateway.httpUrl}/channels/not-a-uuid?token=${TOKEN}`, {
      headers: bearer,
    });

    await expect
      .poll(
        () =>
          gateway.logs.filter(
            (entry) =>
              entry["message"] === "Sent HTTP response" &&
              entry["userId"] === USER,
          ).length,
      )
      .toBeGreaterThanOrEqual(2);
    const unauthenticated = await fetch(`${gateway.httpUrl}/health`);
    await unauthenticated.text();
    await expect
      .poll(() =>
        gateway.logs.some(
          (entry) =>
            entry["message"] === "Sent HTTP response" &&
            entry["userId"] === null &&
            typeof entry["requestId"] === "string",
        ),
      )
      .toBe(true);

    const everything = JSON.stringify(gateway.logs);
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain("Bearer");
    expect(everything).not.toContain("kithwire-token");
  });
});
