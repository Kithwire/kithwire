import { BlockList, isIP } from "node:net";
import { fuzzParameters } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  formatAddress,
  inRange,
  parseAddress,
  parseAddressRange,
  parseAddressRanges,
  resolveClientAddress,
} from "../src/auth/operators/client-address";

const LOAD_BALANCERS = parseAddressRanges("10.0.0.0/8, fd00::/8") ?? [];

// Addresses without the IPv4-mapped prefix, which Kithwire reads as IPv4.
const unmappedIpV6 = fc
  .ipV6()
  .filter((address) => parseAddress(address)?.length === 16);
const address = fc.oneof(fc.ipV4(), unmappedIpV6);
const familyOf = (value: string) => (isIP(value) === 4 ? "ipv4" : "ipv6");

describe("client address properties", () => {
  it("reads every address it formats, as the same address", () => {
    fc.assert(
      fc.property(address, (value) => {
        const bytes = parseAddress(value)!;
        const formatted = formatAddress(bytes);
        expect(isIP(formatted)).toBe(isIP(value));
        expect(parseAddress(formatted)).toEqual(bytes);
      }),
      fuzzParameters(300),
    );
  });

  it("matches ranges as Node's BlockList does", () => {
    const rangeAndAddress = address.chain((network) =>
      fc.record({
        network: fc.constant(network),
        prefix: fc.integer({ min: 0, max: isIP(network) === 4 ? 32 : 128 }),
        candidate: fc.oneof(
          address,
          fc.constant(network),
          isIP(network) === 4 ? fc.ipV4() : unmappedIpV6,
        ),
      }),
    );
    fc.assert(
      fc.property(rangeAndAddress, ({ network, prefix, candidate }) => {
        const range = parseAddressRange(`${network}/${prefix}`)!;
        const oracle = new BlockList();
        oracle.addSubnet(network, prefix, familyOf(network));
        expect(inRange(parseAddress(candidate)!, range)).toBe(
          familyOf(candidate) === familyOf(network) &&
            oracle.check(candidate, familyOf(candidate)),
        );
      }),
      fuzzParameters(300),
    );
  });

  it("is the peer, whatever is forwarded, when the peer is untrusted", () => {
    fc.assert(
      fc.property(address, fc.option(fc.string()), (peer, forwarded) => {
        expect(resolveClientAddress(peer, forwarded ?? undefined, [])).toBe(
          formatAddress(parseAddress(peer)!),
        );
      }),
      fuzzParameters(300),
    );
  });

  it("finds the client behind any chain of trusted proxies, whatever it spoofs", () => {
    const trustedHop = fc.oneof(
      fc
        .tuple(fc.nat(255), fc.nat(255), fc.nat(255))
        .map(([b, c, d]) => `10.${b}.${c}.${d}`),
      fc.constant("fd00::5"),
    );
    const client = address.filter(
      (value) => !LOAD_BALANCERS.some((r) => inRange(parseAddress(value)!, r)),
    );
    fc.assert(
      fc.property(
        fc.array(fc.string().filter((text) => !text.includes(","))),
        client,
        fc.array(trustedHop, { maxLength: 4 }),
        trustedHop,
        (spoofed, actual, hops, peer) => {
          const forwarded = [...spoofed, actual, ...hops].join(", ");
          expect(resolveClientAddress(peer, forwarded, LOAD_BALANCERS)).toBe(
            formatAddress(parseAddress(actual)!),
          );
        },
      ),
      fuzzParameters(300),
    );
  });
});
