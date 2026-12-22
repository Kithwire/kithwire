import { describe, expect, it } from "vitest";
import {
  type AddressRange,
  formatAddress,
  inRange,
  parseAddress,
  parseAddressRange,
  parseAddressRanges,
  resolveClientAddress,
} from "../src/auth/operators/client-address";

const ranges = (value: string): ReadonlyArray<AddressRange> => {
  const parsed = parseAddressRanges(value);
  if (parsed === undefined) throw new Error(`invalid ranges: ${value}`);
  return parsed;
};

const LOAD_BALANCERS = ranges("10.0.0.0/8, fd00::/8");

describe("resolveClientAddress", () => {
  it("is the TCP peer when no proxy is trusted, whatever the client forwards", () => {
    expect(resolveClientAddress("203.0.113.9", "198.51.100.1", [])).toBe(
      "203.0.113.9",
    );
    expect(resolveClientAddress("203.0.113.9", undefined, [])).toBe(
      "203.0.113.9",
    );
  });

  it("is the TCP peer when the peer is not a trusted proxy", () => {
    expect(
      resolveClientAddress("203.0.113.9", "198.51.100.1", LOAD_BALANCERS),
    ).toBe("203.0.113.9");
  });

  it("walks X-Forwarded-For right to left past trusted hops", () => {
    expect(
      resolveClientAddress(
        "10.0.0.2",
        "1.1.1.1, 198.51.100.7, 10.1.2.3, 10.0.0.9",
        LOAD_BALANCERS,
      ),
    ).toBe("198.51.100.7");
  });

  it("ignores whatever a client puts left of its own address", () => {
    expect(
      resolveClientAddress(
        "10.0.0.2",
        "not an address, 203.0.113.1, 198.51.100.7",
        LOAD_BALANCERS,
      ),
    ).toBe("198.51.100.7");
  });

  it("stops at the trusted hop that reported an unreadable address", () => {
    for (const forwarded of [
      "198.51.100.7, garbage",
      "198.51.100.7, ",
      "198.51.100.7,,10.0.0.3",
      "999.1.1.1",
      "",
    ])
      expect(
        resolveClientAddress("10.0.0.2", forwarded, LOAD_BALANCERS),
        forwarded,
      ).toBe(forwarded.endsWith("10.0.0.3") ? "10.0.0.3" : "10.0.0.2");
  });

  it("is the leftmost hop when every hop is trusted", () => {
    expect(
      resolveClientAddress("10.0.0.2", "10.9.9.9, 10.0.0.5", LOAD_BALANCERS),
    ).toBe("10.9.9.9");
    expect(resolveClientAddress("10.0.0.2", undefined, LOAD_BALANCERS)).toBe(
      "10.0.0.2",
    );
  });

  it("reads IPv6 peers and hops, IPv4-mapped peers as IPv4, and ports", () => {
    expect(
      resolveClientAddress(
        "fd00::1",
        "[2001:DB8::7]:443, fd12::3",
        LOAD_BALANCERS,
      ),
    ).toBe("2001:db8:0:0:0:0:0:7");
    expect(
      resolveClientAddress(
        "::ffff:10.0.0.2",
        "203.0.113.5:8080",
        LOAD_BALANCERS,
      ),
    ).toBe("203.0.113.5");
    expect(resolveClientAddress("::ffff:127.0.0.1", undefined, [])).toBe(
      "127.0.0.1",
    );
    expect(resolveClientAddress("fe80::1%eth0", undefined, [])).toBe(
      "fe80:0:0:0:0:0:0:1",
    );
  });

  it("has no address without a readable peer", () => {
    expect(
      resolveClientAddress(undefined, "198.51.100.7", LOAD_BALANCERS),
    ).toBeUndefined();
    expect(resolveClientAddress("unix:/tmp/socket", undefined, [])).toBe(
      undefined,
    );
  });
});

describe("parseAddressRange", () => {
  it.each([
    ["127.0.0.1", "127.0.0.1", 32],
    [" 10.0.0.0/8 ", "10.0.0.0", 8],
    ["0.0.0.0/0", "0.0.0.0", 0],
    ["2001:db8::/32", "2001:db8:0:0:0:0:0:0", 32],
    ["::1", "0:0:0:0:0:0:0:1", 128],
    ["::ffff:10.0.0.0/104", "10.0.0.0", 8],
    ["::ffff:10.0.0.1", "10.0.0.1", 32],
  ])("reads %s", (entry, network, prefix) => {
    const range = parseAddressRange(entry);
    expect(range && formatAddress(range.network)).toBe(network);
    expect(range?.prefix).toBe(prefix);
  });

  it.each([
    "",
    "localhost",
    "10.0.0.0/33",
    "::/129",
    "10.0.0.0/",
    "10.0.0.0/a",
    "10.0.0.0/-1",
    "10.0.0.0/8/8",
    "01.2.3.4",
    "1.2.3.4:80",
    "[::1]",
    "fe80::1%eth0",
    "::ffff:10.0.0.0/95",
  ])("refuses %j", (entry) => {
    expect(parseAddressRange(entry)).toBeUndefined();
  });

  it("reads a list, skipping empty entries, or refuses it whole", () => {
    expect(parseAddressRanges("")).toEqual([]);
    expect(parseAddressRanges(" 10.0.0.1, ,fd00::/8 ")).toHaveLength(2);
    expect(parseAddressRanges("10.0.0.1,proxy.internal")).toBeUndefined();
  });

  it("matches IPv4 and IPv6 ranges bit by bit", () => {
    const [v4] = ranges("192.168.4.0/22");
    const [v6] = ranges("2001:db8:abcd:8000::/49");
    const contains = (range: AddressRange | undefined, address: string) =>
      range !== undefined && inRange(parseAddress(address)!, range);
    expect(contains(v4, "192.168.7.255")).toBe(true);
    expect(contains(v4, "192.168.8.0")).toBe(false);
    expect(contains(v4, "::ffff:192.168.5.1")).toBe(true);
    expect(contains(v6, "2001:db8:abcd:ffff::1")).toBe(true);
    expect(contains(v6, "2001:db8:abcd:7fff::1")).toBe(false);
    expect(contains(v6, "192.168.5.1")).toBe(false);
  });
});
