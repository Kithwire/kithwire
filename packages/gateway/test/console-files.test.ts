import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { OpenApi } from "effect/http-api";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RestApi } from "../src/rest/api/api";
import {
  startTestGateway,
  TEST_CONSOLE,
  TEST_CONSOLE_DIR,
  type TestGateway,
} from "./helpers/gateway";

// The gateway serves the Console's static export at /console
// (rest/server/console-route.ts), against test/fixtures/console.

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

// A request whose path reaches the gateway exactly as written: fetch would
// resolve dot segments and escape backslashes first.
const raw = (
  gateway: TestGateway,
  path: string,
  { method = "GET", headers = {} } = {},
) =>
  new Promise<RawResponse>((resolve, reject) => {
    const url = new URL(gateway.httpUrl);
    const outgoing = request(
      { host: url.hostname, port: url.port, path, method, headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", reject);
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });

const fixture = (file: string) =>
  readFileSync(join(TEST_CONSOLE_DIR, file), "utf8");
const HOME = fixture("index.html");
const CHANNELS = fixture("channels/index.html");
const NOT_FOUND = fixture("404.html");
const ASSET = "/console/_next/static/chunks/app-3f2a9c1d.js";

const scriptHash = (script: string) =>
  `'sha256-${createHash("sha256").update(script).digest("base64")}'`;

let gateway: TestGateway;
beforeAll(async () => {
  gateway = await startTestGateway();
});
afterAll(async () => {
  await gateway.stop();
});

describe("Console pages", () => {
  it("redirects /console to /console/, keeping the query", async () => {
    const bare = await raw(gateway, "/console");
    expect(bare.status).toBe(308);
    expect(bare.headers["location"]).toBe("/console/");
    const query = await raw(gateway, "/console?next=%2Fusers%2F");
    expect(query.headers["location"]).toBe("/console/?next=%2Fusers%2F");
  });

  it("serves index.html at /console/ as a page that is revalidated", async () => {
    const response = await raw(gateway, "/console/");
    expect(response.status).toBe(200);
    expect(response.body).toBe(HOME);
    expect(response.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(response.headers["cache-control"]).toBe("no-cache");
  });

  it("serves a section page from its directory, with or without a query", async () => {
    for (const path of [
      "/console/channels/",
      "/console/channels/?app=a&id=c",
    ]) {
      const response = await raw(gateway, path);
      expect(response.status).toBe(200);
      expect(response.body).toBe(CHANNELS);
    }
  });

  it("redirects a page path without its trailing slash", async () => {
    const response = await raw(gateway, "/console/channels?app=a&id=c");
    expect(response.status).toBe(308);
    expect(response.headers["location"]).toBe("/console/channels/?app=a&id=c");
  });

  it("serves a page's RSC payload as revalidated text", async () => {
    const response = await raw(gateway, "/console/channels/index.txt?_rsc=1");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(response.headers["cache-control"]).toBe("no-cache");
  });

  // A link carries its token in the fragment, which no request holds. A
  // token somebody puts in the query anyway is not logged either.
  it("keeps a token in the set-password page's query out of the request log", async () => {
    const token = "set-password-token-never-logged";
    const response = await raw(
      gateway,
      `/console/set-password/?token=${token}`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toBe(fixture("set-password/index.html"));
    expect(response.headers["referrer-policy"]).toBe("same-origin");
    // The request is logged once its response is sent.
    await vi.waitFor(() =>
      expect(JSON.stringify(gateway.logs)).toContain("/console/set-password/"),
    );
    expect(JSON.stringify(gateway.logs)).not.toContain(token);
  });

  it("answers HEAD for a page without a body", async () => {
    const response = await raw(gateway, "/console/", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.body).toBe("");
  });

  it("sends security headers whose policy allows exactly the export's inline scripts", async () => {
    const { headers } = await raw(gateway, "/console/");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("same-origin");
    expect(headers["x-frame-options"]).toBe("DENY");
    const policy = String(headers["content-security-policy"]);
    const directives = new Map(
      policy.split("; ").map((directive) => {
        const [name, ...sources] = directive.split(" ");
        return [name!, sources] as const;
      }),
    );
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("connect-src")).toEqual(["'self'"]);
    expect([...(directives.get("script-src") ?? [])].sort()).toEqual(
      [
        "'self'",
        scriptHash("(self.__next_f=self.__next_f||[]).push([0])"),
        scriptHash('self.__next_f.push([1,"home"])'),
        scriptHash('self.__next_f.push([1,"channels"])'),
      ].sort(),
    );
  });
});

describe("Console assets", () => {
  it("caches hashed assets for a year, immutably, with their content type", async () => {
    const script = await raw(gateway, ASSET);
    expect(script.status).toBe(200);
    expect(script.body).toBe(fixture("_next/static/chunks/app-3f2a9c1d.js"));
    expect(script.headers["content-type"]).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(script.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(script.headers["x-content-type-options"]).toBe("nosniff");
    expect(script.headers["content-security-policy"]).toBeUndefined();
    const style = await raw(
      gateway,
      "/console/_next/static/css/app-1b2c3d4e.css",
    );
    expect(style.headers["content-type"]).toBe("text/css; charset=utf-8");
  });

  it("answers a matching If-None-Match with 304 and the same cache policy", async () => {
    const first = await raw(gateway, ASSET);
    const etag = String(first.headers["etag"]);
    const second = await raw(gateway, ASSET, {
      headers: { "If-None-Match": etag },
    });
    expect(second.status).toBe(304);
    expect(second.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("answers 404, never a page, for a missing file or asset", async () => {
    for (const path of [
      "/console/_next/static/chunks/missing-0000.js",
      "/console/_next/static/chunks",
      "/console/missing.js",
    ]) {
      const response = await raw(gateway, path);
      expect(response.status, path).toBe(404);
      expect(JSON.parse(response.body), path).toEqual({
        error: "Route not found",
      });
    }
  });
});

describe("pages the export does not have", () => {
  it("answer the export's 404 page with status 404 and the pages' headers", async () => {
    for (const path of ["/console/unknown/", "/console/a/b/c/?id=1"]) {
      const response = await raw(gateway, path);
      expect(response.status, path).toBe(404);
      expect(response.body, path).toBe(NOT_FOUND);
      expect(response.headers["content-type"], path).toBe(
        "text/html; charset=utf-8",
      );
      expect(response.headers["cache-control"], path).toBe("no-cache");
      expect(response.headers["x-frame-options"], path).toBe("DENY");
      expect(response.headers["referrer-policy"], path).toBe("same-origin");
      expect(response.headers["content-security-policy"], path).toContain(
        "frame-ancestors 'none'",
      );
    }
  });

  it("answer the whole 404 page whatever validators or range the request carries", async () => {
    const page = await raw(gateway, "/console/404.html");
    const response = await raw(gateway, "/console/missing/", {
      headers: {
        "If-None-Match": String(page.headers["etag"]),
        "If-Modified-Since": new Date(Date.now() + 60_000).toUTCString(),
        Range: "bytes=0-3",
      },
    });
    expect(response.status).toBe(404);
    expect(response.body).toBe(NOT_FOUND);
    expect(response.headers["etag"]).toBeUndefined();
  });
});

describe("path traversal", () => {
  // packages/gateway/package.json is two directories above the fixture.
  const outside = '"name": "@kithwire/gateway"';
  it.each([
    "/console/../../package.json",
    "/console/../../../package.json",
    "/console/..%2f..%2fpackage.json",
    "/console/%2e%2e/%2e%2e/package.json",
    "/console/%2E%2E%2F%2E%2E%2Fpackage.json",
    "/console/_next/../../../package.json",
    "/console/..%5c..%5cpackage.json",
    "/console/..\\..\\package.json",
    "/console/channels/%00",
    "/console/index.html%00.js",
    "/console/%E0%A4%A",
  ])("refuses %s", async (path) => {
    const response = await raw(gateway, path);
    expect(response.status).toBe(404);
    expect(response.body).not.toContain(outside);
    expect(response.body).not.toContain("fixture");
  });

  it("keeps a doubled slash inside the export", async () => {
    const response = await raw(gateway, "//console//..//..//package.json");
    expect(response.body).not.toContain(outside);
    const absolute = await raw(gateway, "/console//etc/passwd/");
    expect(absolute.status).toBe(404);
    expect(absolute.body).toBe(NOT_FOUND);
  });
});

describe("routing", () => {
  it("serves only GET and HEAD", async () => {
    const response = await raw(gateway, "/console/", { method: "POST" });
    expect(response.status).toBe(404);
  });

  it("leaves /console out of openapi.json", () => {
    const paths = Object.keys(OpenApi.fromApi(RestApi).paths);
    expect(paths.filter((path) => path.startsWith("/console"))).toEqual([]);
  });
});

describe("Console availability", () => {
  it("serves neither /console nor /api/auth when the Console is disabled", async () => {
    const disabled = await startTestGateway({ console: { enabled: false } });
    try {
      expect((await raw(disabled, "/console/")).status).toBe(404);
      expect((await raw(disabled, "/console")).status).toBe(404);
      expect((await raw(disabled, "/api/auth/get-session")).status).toBe(404);
      expect((await raw(disabled, "/health")).status).toBe(200);
    } finally {
      await disabled.stop();
    }
  });

  it("warns at startup and answers 404 when the export is missing, while the API works", async () => {
    const missing = join(TEST_CONSOLE_DIR, "does-not-exist");
    const withoutFiles = await startTestGateway({
      console: { ...TEST_CONSOLE, directory: missing },
    });
    try {
      const warning = withoutFiles.logs.find((entry) =>
        String(entry["message"]).includes("Console files not found"),
      );
      expect(warning?.["level"]).toBe("WARN");
      expect(String(warning?.["message"])).toContain(missing);
      expect((await raw(withoutFiles, "/console/")).status).toBe(404);
      expect((await raw(withoutFiles, "/console")).status).toBe(404);
      expect((await raw(withoutFiles, "/health")).status).toBe(200);
      const session = await raw(withoutFiles, "/api/auth/get-session");
      expect(session.status).toBe(200);
    } finally {
      await withoutFiles.stop();
    }
  });

  it("logs no warning when the export is present", () => {
    expect(
      gateway.logs.filter((entry) =>
        String(entry["message"]).includes("Console files not found"),
      ),
    ).toEqual([]);
  });
});
