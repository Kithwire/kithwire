import { describe, expect, it } from "vitest";
import { isHttpUrl, parseWebUrl } from "../url/web-url";

describe("parseWebUrl", () => {
  it.each([
    "https://example.com",
    "https://example.com/path?q=1#frag",
    "HTTP://Example.COM:8080/x",
    "https://example.com:443/default-port",
    "https://medium.com/@someone/post",
    "https://example.com?@other.example",
    "https://example.com#@other.example",
    "https://[::1]:3100/health",
    "https://sub-domain.example.co.uk/",
    "https://127.0.0.1:8080/",
    "https://example.com:0080/leading-zero-port",
    "https://[2001:DB8:0:0:0:0:0:1]/non-canonical-ipv6",
    "https://[0:0:0:0:0:0:0:0]/",
  ])("reports the host WHATWG navigates to for %s", (raw) => {
    expect(parseWebUrl(raw)).toEqual({ href: raw, host: new URL(raw).host });
  });

  it.each([
    ["a backslash before userinfo", "https://evil.example\\@trusted.example/"],
    ["a backslash in the host", "https://evil.example\\.trusted.example"],
    ["userinfo", "https://trusted.example@evil.example/"],
    ["encoded userinfo", "https://trusted.example%2F@evil.example"],
    ["whitespace", "https://example.com/ path"],
    ["a control character", "https://example.com/\u0000"],
    ["a javascript: URL", "javascript:alert(1)"],
    ["a data: URL", "data:text/html,hi"],
    ["a relative path", "/channels/1"],
    ["a protocol-relative URL", "//example.com"],
    ["an empty host", "https:///path"],
    ["a port out of range", "https://example.com:70000/"],
    ["a non-string", 42],
    // Shrunk counterexamples of web-url.properties.test.ts: WHATWG opens a host
    // other than the one these would display.
    ["a numeric host WHATWG reads as IPv4", "http://0:0"],
    ["a hex IPv4 label", "https://0x7f.1/"],
    ["a single-number IPv4 host", "https://2130706433/"],
    ["a domain ending in a number", "https://example.123/"],
    ["a Unicode host WHATWG shows as punycode", "https://bücher.example/"],
  ])("refuses %s", (_reason, raw) => {
    expect(parseWebUrl(raw)).toBeNull();
    expect(isHttpUrl(raw)).toBe(false);
  });
});
