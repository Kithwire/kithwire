import { describe, expect, it } from "vitest";
import { KithwireResponseError } from "../errors";
import type { TimestampInput } from "../types";
import { answer, createTestClient, failure } from "./support/fake-gateway";
import { wireApiKey } from "./support/wire-fixtures";

const NOW = Date.UTC(2026, 11, 1, 10);
const AT = Date.UTC(2026, 11, 2, 10);
const ISO = "2026-12-02T10:00:00.000Z";

const issued = (expiresAt: number) =>
  answer(200, { token: "jwt", session_id: "s", expires_at: expiresAt });

const clientAt = (now: number) => createTestClient({}, { now: () => now });

describe("a timestamp the SDK returns", () => {
  it("is an ISO 8601 string, also where the gateway sends milliseconds", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(issued(AT));

    const session = await kithwire.users.sessions.issue("alice");

    expect(session.expiresAt).toBe(ISO);
  });

  it.each([
    ["a time no date can hold", 9e15],
    ["a fraction", AT + 0.5],
    ["a string", ISO],
  ])("is refused when the gateway sends %s for it", async (_, expiresAt) => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(
      answer(200, { token: "jwt", session_id: "s", expires_at: expiresAt }),
    );

    const error = await failure(kithwire.users.sessions.issue("alice"));

    expect(error).toBeInstanceOf(KithwireResponseError);
    expect(error).toMatchObject({
      message: expect.stringContaining("body.expires_at"),
    });
  });

  it("is refused when the gateway sends text that is no timestamp", async () => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(200, { ...wireApiKey, created_at: "yesterday" }));

    const error = await failure(kithwire.apiKeys.update("k", { name: "n" }));

    expect(error).toBeInstanceOf(KithwireResponseError);
    expect(error).toMatchObject({
      message: expect.stringContaining("body.created_at is not a timestamp"),
    });
  });
});

describe("a timestamp the SDK takes", () => {
  const forms: [string, TimestampInput][] = [
    ["a Date", new Date(AT)],
    ["an ISO 8601 string", ISO],
    ["an ISO 8601 string with an offset", "2026-12-02T15:30:00+05:30"],
    ["milliseconds since the epoch", AT],
  ];

  it.each(forms)("may be %s when a session is issued", async (_, expiresAt) => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(issued(AT));

    await kithwire.users.sessions.issue("alice", { expiresAt });

    expect(gateway.requests[0]?.body).toEqual({ expires_at: AT });
  });

  it.each(forms)("may be %s when a key is created", async (_, expiresAt) => {
    const { kithwire, gateway } = createTestClient();
    gateway.script(answer(201, { ...wireApiKey, secret: "kithwire_sk_new" }));

    await kithwire.apiKeys.create({ name: "backend", grants: [], expiresAt });

    expect(gateway.requests[0]?.body).toMatchObject({ expires_at: ISO });
  });

  it.each([
    ["an invalid Date", new Date(Number.NaN)],
    ["text that is no date", "tomorrow"],
    ["a date without a time", "2026-12-02"],
    ["a time without a zone", "2026-12-02T10:00:00"],
    ["a number that is not finite", Number.POSITIVE_INFINITY],
    ["a number no date can hold", 9e15],
  ] as [string, TimestampInput][])(
    "is refused when it is %s, before sending anything",
    async (_, expiresAt) => {
      const { kithwire, gateway } = createTestClient();

      await expect(
        kithwire.users.sessions.issue("alice", { expiresAt }),
      ).rejects.toThrow(TypeError);
      await expect(
        kithwire.apiKeys.create({ name: "backend", grants: [], expiresAt }),
      ).rejects.toThrow(
        new TypeError(
          "Kithwire Admin API: expiresAt must be a Date, an ISO 8601 date-time with a time zone, or milliseconds since the epoch",
        ),
      );
      expect(gateway.requests).toEqual([]);
    },
  );
});

describe("a session's lifetime", () => {
  it("is the Application's default when neither option is given", async () => {
    const { kithwire, gateway } = clientAt(NOW);
    gateway.script(issued(AT));

    await kithwire.users.sessions.issue("alice");

    expect(gateway.requests[0]?.body).toEqual({});
  });

  it("can be given in seconds from now", async () => {
    const { kithwire, gateway } = clientAt(NOW);
    gateway.script(issued(NOW + 900_000));

    const session = await kithwire.users.sessions.issue("alice", {
      ttlSeconds: 900,
    });

    expect(gateway.requests[0]?.body).toEqual({ expires_at: NOW + 900_000 });
    expect(session.expiresAt).toBe("2026-12-01T10:15:00.000Z");
  });

  it("is given one way: ttlSeconds and expiresAt together are refused", async () => {
    const { kithwire, gateway } = clientAt(NOW);
    const both = { ttlSeconds: 900, expiresAt: new Date(AT) };

    await expect(
      // @ts-expect-error The types allow one of the two.
      kithwire.users.sessions.issue("alice", both),
    ).rejects.toThrow(
      new TypeError(
        "Kithwire Admin API: give ttlSeconds or expiresAt, not both",
      ),
    );
    expect(gateway.requests).toEqual([]);
  });

  it.each([0, -60, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses ttlSeconds %d",
    async (ttlSeconds) => {
      const { kithwire, gateway } = clientAt(NOW);

      await expect(
        kithwire.users.sessions.issue("alice", { ttlSeconds }),
      ).rejects.toThrow(
        new TypeError(
          "Kithwire Admin API: ttlSeconds must be a positive number",
        ),
      );
      expect(gateway.requests).toEqual([]);
    },
  );
});
