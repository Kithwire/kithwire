import { canonicalIPv6 } from "./ipv6";

/** Scheme, authority, path, query and fragment of an absolute URL. */
const URL_PARTS =
  /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i;

/** A DNS name or IPv4 address: labels of letters, digits, `-` and `_`. */
const HOST_NAME =
  /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*\.?$/;
const DEFAULT_PORTS: Record<string, number> = { http: 80, https: 443 };
const MAX_PORT = 65_535;
const ADVICE =
  'Pass the gateway root, such as "https://chat.example.com": the client adds the REST paths and the WebSocket endpoint itself.';

function refuse(shown: string, reason: string): never {
  throw new TypeError(`Kithwire gateway URL${shown} ${reason}. ${ADVICE}`);
}

/**
 * What an error may repeat of a rejected URL: scheme, host, port and path.
 * Credentials, the query and the fragment are never repeated; they may be
 * secrets, and errors reach logs.
 */
function shownParts(scheme: string, authority: string, path: string): string {
  // An "@" anywhere may delimit credentials (a password can hold a "/").
  if (`${authority}${path}`.includes("@")) return "";
  return ` ${JSON.stringify(`${scheme.toLowerCase()}://${authority}${path}`)}`;
}

/**
 * A host whose last label is a number is an IPv4 address to every URL
 * parser, in forms (`1.2`, `010.0.0.1`, `0x7f.1`) that name another address
 * than they spell. Only four plain decimal octets are accepted.
 */
function oddAddress(host: string): boolean {
  const labels = host.replace(/\.$/, "").split(".");
  const last = labels[labels.length - 1] ?? "";
  if (!/^(\d+|0x[0-9a-f]*)$/.test(last)) return false;
  return !(
    labels.length === 4 &&
    !host.endsWith(".") &&
    labels.every(
      (label) => /^(0|[1-9]\d{0,2})$/.test(label) && Number(label) <= 255,
    )
  );
}

/** `[address]` in its canonical spelling, or undefined when it is none. */
function bracketedAddress(host: string): string | undefined {
  if (!host.startsWith("[") || !host.endsWith("]")) return undefined;
  const address = canonicalIPv6(host.slice(1, -1));
  return address === undefined ? undefined : `[${address}]`;
}

/** A DNS name or plain IPv4 address, or undefined when it is neither. */
function plainHost(host: string): string | undefined {
  return HOST_NAME.test(host) && !oddAddress(host) ? host : undefined;
}

/** The canonical `host` or `host:port` of an authority, or why it is none. */
function hostAndPort(
  authority: string,
  protocol: string,
): { value: string } | { reason: string } {
  const lower = authority.toLowerCase();
  const closing = lower.lastIndexOf("]");
  const portAt = lower.indexOf(":", closing + 1);
  const host = portAt < 0 ? lower : lower.slice(0, portAt);
  if (host === "") return { reason: "has no host" };
  const bracketed = host.startsWith("[") || closing >= 0;
  const name = bracketed ? bracketedAddress(host) : plainHost(host);
  if (name === undefined)
    return { reason: "has a host that is not a valid name or address" };
  if (portAt < 0) return { value: name };
  const digits = lower.slice(portAt + 1);
  const port = /^\d{1,5}$/.test(digits) ? Number(digits) : 0;
  if (port < 1 || port > MAX_PORT)
    return { reason: `has a port that is not a number from 1 to ${MAX_PORT}` };
  return {
    value: port === DEFAULT_PORTS[protocol] ? name : `${name}:${port}`,
  };
}

/**
 * The gateway root a client was given, in its one canonical spelling: scheme
 * and host in lower case, no default port, no trailing slash. Throws a
 * `TypeError` naming the mistake for anything else: REST paths and `/ws` are
 * appended to this URL, so a path such as `/chat/v1` or `/ws`, a query or a
 * WebSocket scheme would only fail later, as a 404 on every request. The
 * error repeats the scheme, host and path it was given, never credentials, a
 * query or a fragment.
 */
export function gatewayRoot(url: string): string {
  if (typeof url !== "string" || url.trim() === "") refuse("", "is missing");
  const parts = URL_PARTS.exec(url.trim());
  if (!parts) refuse("", "is not an absolute URL");
  const [, scheme = "", authority = "", path = "", query, fragment] = parts;
  const protocol = scheme.toLowerCase();
  const shown = shownParts(scheme, authority, path);
  if (protocol === "ws" || protocol === "wss")
    refuse(
      shown,
      `uses ${protocol}://, but the client derives the WebSocket URL from the http(s) root`,
    );
  if (protocol !== "http" && protocol !== "https")
    refuse(shown, "must start with http:// or https://");
  if (authority.includes("@"))
    refuse(shown, "must not carry credentials; the token comes from getToken");
  const host = hostAndPort(authority, protocol);
  if ("reason" in host) refuse(shown, host.reason);
  if (path.replace(/\/+$/, "") !== "")
    refuse(shown, `has the path ${JSON.stringify(path)}`);
  if (query !== undefined || fragment !== undefined)
    refuse(shown, "has a query or a fragment");
  return `${protocol}://${host.value}`;
}

/**
 * The spelling under which a gateway's data is stored: the canonical root
 * when `url` is one, so `HTTPS://Chat.example.com:443/` names the same
 * gateway as `https://chat.example.com`. A URL `gatewayRoot` refuses (a
 * `ChatClientImpl` constructed directly may hold one) is kept as given,
 * without its trailing slashes.
 */
export function canonicalGatewayUrl(url: string): string {
  try {
    return gatewayRoot(url);
  } catch {
    return url.replace(/\/+$/, "");
  }
}
