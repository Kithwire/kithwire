import { createServer, type Server } from "node:http";
import { AuthError } from "@kithwire/chat-core";
import { afterEach, describe, expect, it } from "vitest";
import { fetchDemoSession } from "../session";

let server: Server | undefined;
afterEach(
  () =>
    new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve()),
);

async function backend(status: number, body: string): Promise<string> {
  server = createServer((_request, response) =>
    response
      .writeHead(status, { "Content-Type": "application/json" })
      .end(body),
  );
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null)
    throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

describe("fetchDemoSession", () => {
  it("returns the session the backend issued", async () => {
    const url = await backend(200, JSON.stringify({ token: "jwt" }));
    await expect(fetchDemoSession(url, "alice")).resolves.toBe("jwt");
  });

  it("turns 401 into AuthError so the SDK reports unauthorized", async () => {
    const url = await backend(401, "{}");
    await expect(fetchDemoSession(url, "alice")).rejects.toBeInstanceOf(
      AuthError,
    );
  });

  it("refuses a success without a token instead of returning undefined", async () => {
    const url = await backend(200, "{}");
    await expect(fetchDemoSession(url, "alice")).rejects.toThrow(/no token/);
  });
});
