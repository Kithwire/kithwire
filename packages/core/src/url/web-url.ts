/** An absolute http(s) URL whose host every parser agrees on. */
export interface WebUrl {
  href: string;
  /** Lowercased host with any non-default port, as WHATWG `URL.host` reports it. */
  host: string;
}

// Whitespace, control characters and backslashes are rejected outright: WHATWG
// parsers treat `\` as `/` in http(s) URLs while RFC 3986 parsers (Android's
// Uri) keep it in the authority, so the two disagree on the host.
const AMBIGUOUS_CHARACTER = /[\s\\\u0000-\u001f\u007f]/;
// The authority ends at the first `/`, `?` or `#`; `@` is excluded from it so
// userinfo (`https://trusted@evil`) is refused.
const HTTP_URL = /^(https?):\/\/([^/?#@]+)(?:[/?#].*)?$/is;
// ASCII hosts only: WHATWG shows a Unicode label as punycode (`xn--…`), so a
// Unicode host would not be the host the user is shown.
const HOST_AND_PORT =
  /^(?<host>\[[0-9a-f:]+\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.?)(?::(?<port>\d{1,5}))?$/i;
const DEFAULT_PORT: Record<string, number> = { http: 80, https: 443 };
// WHATWG parses a host whose last label is a number as IPv4 (`0x7f.1`,
// `2130706433`, `127.1` all open 127.0.0.1), so only the dotted-quad form,
// which it leaves unchanged, is shown as is.
const NUMERIC_LABEL = /^(?:\d+|0x[0-9a-f]*)$/i;
const DOTTED_QUAD =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/i;

/** The host as WHATWG `URL.host` serializes it, or null when it would differ or fail. */
function canonicalHost(host: string): string | null {
  if (host.startsWith("[")) return canonicalIpv6(host.slice(1, -1));
  const labels = host.toLowerCase().split(".");
  const last = labels.at(-1) === "" ? labels.at(-2) : labels.at(-1);
  if (last !== undefined && NUMERIC_LABEL.test(last))
    return DOTTED_QUAD.test(host) ? host : null;
  return host.toLowerCase();
}

/** WHATWG's IPv6 serialization: lowercase, no leading zeros, first longest zero run as `::`. */
function canonicalIpv6(address: string): string | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const groups = halves.map((half) => (half === "" ? [] : half.split(":")));
  const written = groups.flat();
  if (!written.every((group) => IPV6_GROUP.test(group))) return null;
  const missing = 8 - written.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const pieces = [
    ...(groups[0] ?? []),
    ...Array<string>(halves.length === 2 ? missing : 0).fill("0"),
    ...(groups[1] ?? []),
  ].map((group) => Number.parseInt(group, 16));
  return `[${serializeIpv6(pieces)}]`;
}

function longestZeroRun(pieces: number[]): number {
  let best = -1;
  let bestLength = 1;
  for (let start = 0; start < pieces.length; start++) {
    let length = 0;
    while (pieces[start + length] === 0) length++;
    if (length > bestLength) [best, bestLength] = [start, length];
  }
  return best;
}

function serializeIpv6(pieces: number[]): string {
  const compress = longestZeroRun(pieces);
  let output = "";
  let skippingZeros = false;
  pieces.forEach((piece, index) => {
    if (skippingZeros && piece === 0) return;
    skippingZeros = false;
    if (index === compress) {
      output += index === 0 ? "::" : ":";
      skippingZeros = true;
      return;
    }
    output += piece.toString(16);
    if (index !== pieces.length - 1) output += ":";
  });
  return output;
}

/**
 * Parse a link, image source or attachment URL from message data. Returns
 * `null` for anything but an unambiguous absolute http(s) URL, so the host a
 * user is shown is the host the browser or OS will open.
 */
export function parseWebUrl(raw: unknown): WebUrl | null {
  if (typeof raw !== "string" || AMBIGUOUS_CHARACTER.test(raw)) return null;
  const url = HTTP_URL.exec(raw);
  const scheme = url?.[1]?.toLowerCase();
  const authority = url?.[2];
  if (!scheme || !authority) return null;
  const parts = HOST_AND_PORT.exec(authority)?.groups;
  const host = parts?.["host"] && canonicalHost(parts["host"]);
  if (!parts || !host) return null;
  const port = parts["port"] === undefined ? undefined : Number(parts["port"]);
  if (port !== undefined && port > 65_535) return null;
  const explicitPort =
    port === undefined || port === DEFAULT_PORT[scheme] ? "" : `:${port}`;
  return { href: raw, host: `${host}${explicitPort}` };
}

/** Whether `raw` is safe to use as an `href` or image `src`. */
export function isHttpUrl(raw: unknown): raw is string {
  return parseWebUrl(raw) !== null;
}
