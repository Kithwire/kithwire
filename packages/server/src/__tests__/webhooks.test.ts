import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { constantTimeEqual } from "../constant-time";
import {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURES_MAX,
  type WebhookSignatureCheck,
} from "../webhooks";

// The vector in docs/webhooks.md, which the gateway's own signing test pins.
const SECRET = "whsec_dGVzdC1zZWNyZXQtZm9yLWRvY3M";
const AT = 1_700_000_000;
const AT_MS = AT * 1000;
const BODY =
  '{"id":"7b0c7a52-6d0e-4a61-9d0c-2f1f8a3b9c11","type":"message.new"}';
const MAC = "546b7111333db66c14a96831a7bf9b6b265b05e4558dbe1978069f42cf16dcad";
const HEADER = `t=${AT},v1=${MAC}`;

const check = (overrides: Partial<WebhookSignatureCheck>) =>
  verifyWebhookSignature({
    secret: SECRET,
    header: HEADER,
    body: BODY,
    now: AT_MS,
    ...overrides,
  });

const signed = (secret: string, at: number, body: string) =>
  `t=${at},v1=${createHmac("sha256", secret).update(`${at}.${body}`).digest("hex")}`;

describe("verifyWebhookSignature", () => {
  it("accepts the documented delivery", async () => {
    await expect(check({})).resolves.toBe(true);
  });

  it("accepts what the gateway signs, for any body and secret", async () => {
    const body = JSON.stringify({ text: "héllo 👋", n: [1, 2] });
    await expect(
      check({ secret: "another", body, header: signed("another", AT, body) }),
    ).resolves.toBe(true);
  });

  it("reads a body given as bytes as the same body", async () => {
    await expect(check({ body: new TextEncoder().encode(BODY) })).resolves.toBe(
      true,
    );
  });

  it("refuses a body that changed by one byte", async () => {
    await expect(
      check({ body: BODY.replace("message.new", "message.neW") }),
    ).resolves.toBe(false);
    await expect(check({ body: `${BODY} ` })).resolves.toBe(false);
  });

  it("refuses another endpoint's secret", async () => {
    await expect(check({ secret: "whsec_someone-elses-secret" })).resolves.toBe(
      false,
    );
  });

  it("refuses a signature replayed under a new timestamp", async () => {
    await expect(
      check({ header: `t=${AT + 60},v1=${MAC}`, now: AT_MS + 60_000 }),
    ).resolves.toBe(false);
  });

  describe("the timestamp tolerance", () => {
    it("is 300 seconds either way by default, inclusive", async () => {
      expect(DEFAULT_WEBHOOK_TOLERANCE_SECONDS).toBe(300);
      await expect(check({ now: AT_MS + 300_000 })).resolves.toBe(true);
      await expect(check({ now: AT_MS - 300_000 })).resolves.toBe(true);
      await expect(check({ now: AT_MS + 300_001 })).resolves.toBe(false);
      await expect(check({ now: AT_MS - 300_001 })).resolves.toBe(false);
    });

    it("can be narrowed or widened", async () => {
      await expect(
        check({ now: AT_MS + 30_000, toleranceSeconds: 10 }),
      ).resolves.toBe(false);
      await expect(
        check({ now: AT_MS + 3_600_000, toleranceSeconds: 3600 }),
      ).resolves.toBe(true);
      await expect(check({ now: AT_MS, toleranceSeconds: 0 })).resolves.toBe(
        true,
      );
    });

    it("reads the clock when no time is given", async () => {
      const at = Math.floor(Date.now() / 1000);
      await expect(
        verifyWebhookSignature({
          secret: SECRET,
          header: signed(SECRET, at, BODY),
          body: BODY,
        }),
      ).resolves.toBe(true);
      await expect(
        verifyWebhookSignature({ secret: SECRET, header: HEADER, body: BODY }),
      ).resolves.toBe(false);
    });

    it("takes the time as a Date, an ISO 8601 string or epoch milliseconds", async () => {
      const iso = new Date(AT_MS + 299_000).toISOString();
      await expect(check({ now: new Date(AT_MS) })).resolves.toBe(true);
      await expect(check({ now: iso })).resolves.toBe(true);
      await expect(check({ now: AT_MS + 299_000 })).resolves.toBe(true);
    });

    it("refuses a time or a tolerance that is not one before checking anything", async () => {
      await expect(check({ now: "yesterday" })).rejects.toThrow(TypeError);
      await expect(check({ toleranceSeconds: -1 })).rejects.toThrow(TypeError);
      await expect(
        check({ toleranceSeconds: Number.POSITIVE_INFINITY }),
      ).rejects.toThrow(TypeError);
    });
  });

  it("accepts a header in which any of several v1 signatures matches", async () => {
    const other = "0".repeat(64);
    for (const header of [
      `t=${AT},v1=${MAC},v1=${other}`,
      `t=${AT},v1=${other},v1=${MAC}`,
      `t=${AT},v1=${MAC},v1=${MAC}`,
      `t=${AT},${Array.from({ length: WEBHOOK_SIGNATURES_MAX - 1 }, () => `v1=${other}`).join(",")},v1=${MAC}`,
    ])
      await expect(check({ header }), header).resolves.toBe(true);
    await expect(
      check({ header: `t=${AT},v1=${other},v1=${"1".repeat(64)}` }),
    ).resolves.toBe(false);
  });

  it("refuses a header with more signatures than it compares", async () => {
    const other = "0".repeat(64);
    const header = `t=${AT},${Array.from({ length: WEBHOOK_SIGNATURES_MAX }, () => `v1=${other}`).join(",")},v1=${MAC}`;
    await expect(check({ header })).resolves.toBe(false);
  });

  it("refuses a missing or malformed header without throwing", async () => {
    for (const header of [
      null,
      undefined,
      "",
      MAC,
      `t=${AT}`,
      `v1=${MAC}`,
      `t=${AT},v1=${MAC.slice(2)}`,
      `t=${AT},v1=${MAC.toUpperCase()}`,
      `t=${AT},v1=${MAC},`,
      `t=${AT},v1=${MAC},v0=${MAC}`,
      `t=${AT},t=${AT},v1=${MAC}`,
      ` t=${AT},v1=${MAC}`,
      `t=soon,v1=${MAC}`,
      `t=1${"0".repeat(15)},v1=${MAC}`,
    ])
      await expect(check({ header }), String(header)).resolves.toBe(false);
  });
});

describe("constantTimeEqual", () => {
  // Counts every byte read, so the work done can be compared across inputs.
  const counted = (bytes: Uint8Array, reads: { count: number }) =>
    new Proxy(bytes, {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads.count++;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  const readsComparing = (a: Uint8Array, b: Uint8Array) => {
    const reads = { count: 0 };
    const equal = constantTimeEqual(counted(a, reads), counted(b, reads));
    return { equal, reads: reads.count };
  };

  const base = Uint8Array.from({ length: 32 }, (_, i) => i);
  const differingAt = (index: number) => {
    const other = base.slice();
    other[index] = (other[index] ?? 0) ^ 0xff;
    return other;
  };

  it("answers whether the bytes are equal", () => {
    expect(constantTimeEqual(base, base.slice())).toBe(true);
    expect(constantTimeEqual(base, differingAt(31))).toBe(false);
    expect(constantTimeEqual(base, base.subarray(0, 31))).toBe(false);
    expect(constantTimeEqual(new Uint8Array(), new Uint8Array())).toBe(true);
  });

  it("reads every byte, wherever the first difference is", () => {
    const work = [
      differingAt(0),
      differingAt(15),
      differingAt(31),
      base.slice(),
    ].map((other) => readsComparing(base, other));
    expect(work.map(({ equal }) => equal)).toEqual([false, false, false, true]);
    expect(new Set(work.map(({ reads }) => reads))).toEqual(new Set([64]));
  });
});
