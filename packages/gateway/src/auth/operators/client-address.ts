import { isIPv4, isIPv6 } from "node:net";

// The client address Better Auth keys Operator sign-in rate limits and
// session ip_address on. Kithwire derives it from the TCP peer: a forwarded
// header counts only when the peer is a trusted proxy (CONSOLE_TRUSTED_PROXIES),
// and then X-Forwarded-For is walked right to left past every trusted hop.

// An address as bytes: 4 for IPv4 (an IPv4-mapped IPv6 address included),
// 16 for IPv6.
type AddressBytes = Uint8Array;

// An IP or CIDR range from CONSOLE_TRUSTED_PROXIES.
export interface AddressRange {
  readonly network: AddressBytes;
  readonly prefix: number;
}

const IPV4_WITH_PORT = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/;
const BRACKETED_IPV6 = /^\[([^\]]+)\](?::\d{1,5})?$/;
const PREFIX = /^\d{1,3}$/;
const MAPPED_PREFIX_BITS = 96;

const ipv4Bytes = (address: string): AddressBytes =>
  Uint8Array.from(address.split("."), Number);

// An address Node accepts as IPv6, its zone already removed.
const ipv6Bytes = (address: string): AddressBytes => {
  const lastColon = address.lastIndexOf(":");
  const tail = address.slice(lastColon + 1);
  const text = tail.includes(".")
    ? `${address.slice(0, lastColon + 1)}${hexPair(ipv4Bytes(tail))}`
    : address;
  const [head = "", rest] = text.split("::");
  const groupsOf = (part: string) => (part === "" ? [] : part.split(":"));
  const left = groupsOf(head);
  const right = rest === undefined ? [] : groupsOf(rest);
  const groups = [
    ...left,
    ...Array<string>(8 - left.length - right.length).fill("0"),
    ...right,
  ];
  const bytes = new Uint8Array(16);
  groups.forEach((group, index) => {
    const value = Number.parseInt(group, 16);
    bytes[index * 2] = value >> 8;
    bytes[index * 2 + 1] = value & 0xff;
  });
  return bytes;
};

// The last two groups of an IPv6 address written with an IPv4 tail.
const hexPair = ([a = 0, b = 0, c = 0, d = 0]: AddressBytes) =>
  `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;

const isMapped = (bytes: AddressBytes) =>
  bytes.length === 16 &&
  bytes.subarray(0, 10).every((byte) => byte === 0) &&
  bytes[10] === 0xff &&
  bytes[11] === 0xff;

// A bare IPv4 or IPv6 address (an IPv6 zone is ignored), IPv4-mapped IPv6
// read as IPv4; undefined for anything else.
const bareAddress = (text: string): AddressBytes | undefined => {
  if (isIPv4(text)) return ipv4Bytes(text);
  const address = text.split("%")[0] ?? "";
  if (!text.includes(":") || !isIPv6(address)) return undefined;
  const bytes = ipv6Bytes(address);
  return isMapped(bytes) ? bytes.subarray(12) : bytes;
};

// One address as a socket or a proxy reports it: bare, `a.b.c.d:port`,
// `[v6]` or `[v6]:port`.
export const parseAddress = (value: string): AddressBytes | undefined => {
  const text = value.trim();
  const bracketed = BRACKETED_IPV6.exec(text)?.[1];
  if (bracketed !== undefined)
    return bracketed.includes(":") ? bareAddress(bracketed) : undefined;
  return bareAddress(IPV4_WITH_PORT.exec(text)?.[1] ?? text);
};

// `address` or `address/prefix`, the prefix within the address's family. An
// IPv4-mapped range is read as IPv4 and needs a prefix of at least 96.
export const parseAddressRange = (value: string): AddressRange | undefined => {
  const [address = "", prefixText, ...extra] = value.trim().split("/");
  if (extra.length > 0) return undefined;
  const parsed = bareAddress(address);
  if (parsed === undefined || address.includes("%")) return undefined;
  const mapped = parsed.length === 4 && address.includes(":");
  const bits = parsed.length * 8;
  if (prefixText === undefined) return { network: parsed, prefix: bits };
  if (!PREFIX.test(prefixText)) return undefined;
  const prefix = Number(prefixText) - (mapped ? MAPPED_PREFIX_BITS : 0);
  return prefix >= 0 && prefix <= bits
    ? { network: parsed, prefix }
    : undefined;
};

// Every entry of a comma-separated list, or undefined when one is not an IP
// or CIDR range. Empty entries are ignored.
export const parseAddressRanges = (
  value: string,
): ReadonlyArray<AddressRange> | undefined => {
  const ranges: Array<AddressRange> = [];
  for (const entry of value.split(",")) {
    if (entry.trim() === "") continue;
    const range = parseAddressRange(entry);
    if (range === undefined) return undefined;
    ranges.push(range);
  }
  return ranges;
};

export const inRange = (address: AddressBytes, range: AddressRange) => {
  if (address.length !== range.network.length) return false;
  for (let bit = 0; bit < range.prefix; bit += 8) {
    const take = Math.min(8, range.prefix - bit);
    const mask = (0xff << (8 - take)) & 0xff;
    const index = bit / 8;
    if (((address[index] ?? 0) & mask) !== ((range.network[index] ?? 0) & mask))
      return false;
  }
  return true;
};

export const formatAddress = (address: AddressBytes): string => {
  if (address.length === 4) return address.join(".");
  const groups: Array<string> = [];
  for (let index = 0; index < 16; index += 2)
    groups.push(
      (((address[index] ?? 0) << 8) | (address[index + 1] ?? 0)).toString(16),
    );
  return groups.join(":");
};

// The client: the peer unless it is a trusted proxy; then, right to left
// through X-Forwarded-For, the first hop that is not a trusted proxy. An
// unreadable hop ends the walk at the trusted hop that reported it, and a
// chain of trusted hops ends at its leftmost. Undefined only without a
// readable peer.
export const resolveClientAddress = (
  peer: string | undefined,
  forwardedFor: string | undefined,
  trustedProxies: ReadonlyArray<AddressRange>,
): string | undefined => {
  let client = peer === undefined ? undefined : parseAddress(peer);
  if (client === undefined) return undefined;
  const trusted = (address: AddressBytes) =>
    trustedProxies.some((range) => inRange(address, range));
  const hops = forwardedFor === undefined ? [] : forwardedFor.split(",");
  for (let index = hops.length - 1; index >= 0 && trusted(client); index--) {
    const hop = parseAddress(hops[index] ?? "");
    if (hop === undefined) break;
    client = hop;
  }
  return formatAddress(client);
};
