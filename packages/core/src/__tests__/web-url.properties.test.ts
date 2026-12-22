import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fuzzParameters, fuzzTimeout } from "../testing";
import { parseWebUrl } from "../url/web-url";

const label = fc.oneof(
  fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,6}[a-z0-9]$/),
  fc.stringMatching(/^[0-9]{1,10}$/),
  fc.constantFrom(
    "0x7f",
    "0X10",
    "0177",
    "xn--bcher-kva",
    "bücher",
    "ПРИМЕР",
    "ex%61mple",
    "localhost",
  ),
);
const host = fc.oneof(
  fc
    .array(label, { minLength: 1, maxLength: 4 })
    .map((labels) => labels.join(".")),
  fc.constantFrom(
    "[::1]",
    "[::FFFF:1.2.3.4]",
    "[2001:DB8::1]",
    "1.2.3.4",
    "127.1",
    "2130706433",
  ),
);
const port = fc.oneof(
  fc.constant(""),
  fc.integer({ min: 0, max: 70_000 }).map((p) => `:${p}`),
  fc.constantFrom(":", ":0080", ":443", ":80"),
);
const userinfo = fc.constantFrom("", "", "", "user@", "a:b@");
const rest = fc.oneof(
  fc.constant(""),
  fc.webPath(),
  fc.constantFrom("/?q=1", "#frag", "/%2e%2e/x", "/@evil", "\\evil", "/ space"),
);
const scheme = fc.constantFrom(
  "http",
  "https",
  "HTTPS",
  "javascript",
  "data",
  "ftp",
);
const urlLike = fc
  .tuple(scheme, userinfo, host, port, rest)
  .map(([s, u, h, p, r]) => `${s}://${u}${h}${p}${r}`);

describe("parseWebUrl against WHATWG URL", () => {
  it(
    "shows the host a browser navigates to for every URL it accepts",
    () => {
      fc.assert(
        fc.property(fc.oneof(urlLike, fc.webUrl(), fc.string()), (raw) => {
          const parsed = parseWebUrl(raw);
          if (!parsed) return;
          const url = new URL(raw);
          expect(["http:", "https:"]).toContain(url.protocol);
          expect(url.username).toBe("");
          expect(url.password).toBe("");
          expect(parsed.host).toBe(url.host);
          expect(parsed.href).toBe(raw);
        }),
        fuzzParameters(1000),
      );
    },
    fuzzTimeout(),
  );
});
