import { TLSSocket } from "node:tls";
import { Option } from "effect";
import type { HttpServerRequest } from "effect/http";
import {
  type AddressRange,
  inRange,
  parseAddress,
} from "../../auth/operators/client-address";

// CSRF for Console sessions: a cookie-authenticated Admin API
// request, GET included, is accepted only when the browser says it comes from
// the deployment itself or a trusted Console origin. A cross-site page could
// otherwise make an Operator's browser send the cookie (SameSite=Lax allows a
// top-level GET) and forge a Content-read or refusal row in their name.

export interface ConsoleOriginSettings {
  // CONSOLE_PUBLIC_URL's origin: its scheme is the deployment's.
  readonly publicUrl: string | undefined;
  // CONSOLE_PUBLIC_URL, CONSOLE_TRUSTED_ORIGINS and, outside production, the
  // development Console.
  readonly trustedOrigins: ReadonlyArray<string>;
  // Peers whose X-Forwarded-Proto is believed (CONSOLE_TRUSTED_PROXIES).
  readonly trustedProxies: ReadonlyArray<AddressRange>;
}

// The header the Console sends on every Admin API request. A page on another
// origin cannot add it without a CORS preflight, which only trusted origins
// pass, and a navigation cannot add it at all.
export const CONSOLE_REQUEST_HEADER = "x-kithwire-console";

// What a request tells about where it comes from.
export interface OriginSignals {
  readonly origin: string | undefined;
  readonly secFetchSite: string | undefined;
  readonly consoleHeader: boolean;
  readonly host: string | undefined;
  // The TCP peer.
  readonly peer: string | undefined;
  readonly forwardedProto: string | undefined;
  readonly overTls: boolean;
}

export const originSignals = (
  request: HttpServerRequest.HttpServerRequest,
): OriginSignals => ({
  origin: request.headers["origin"],
  secFetchSite: request.headers["sec-fetch-site"],
  consoleHeader: request.headers[CONSOLE_REQUEST_HEADER] !== undefined,
  host: request.headers["host"],
  peer: Option.getOrUndefined(request.remoteAddress),
  forwardedProto: request.headers["x-forwarded-proto"],
  overTls: isTlsRequest(request.source),
});

const isTlsRequest = (source: unknown) =>
  typeof source === "object" &&
  source !== null &&
  "socket" in source &&
  source.socket instanceof TLSSocket;

const isTrustedPeer = (
  peer: string | undefined,
  proxies: ReadonlyArray<AddressRange>,
) => {
  const address = peer === undefined ? undefined : parseAddress(peer);
  return (
    address !== undefined && proxies.some((range) => inRange(address, range))
  );
};

// The scheme the deployment is reached by: CONSOLE_PUBLIC_URL's when set;
// else https over TLS or when a trusted proxy forwards an https request;
// else http. A proxy's list names the client-facing scheme first.
export const deploymentScheme = (
  settings: ConsoleOriginSettings,
  signals: OriginSignals,
): "http:" | "https:" => {
  if (settings.publicUrl !== undefined)
    return new URL(settings.publicUrl).protocol === "https:"
      ? "https:"
      : "http:";
  if (signals.overTls) return "https:";
  const forwarded = signals.forwardedProto?.split(",")[0]?.trim().toLowerCase();
  return forwarded === "https" &&
    isTrustedPeer(signals.peer, settings.trustedProxies)
    ? "https:"
    : "http:";
};

// An http(s) URL's origin, or undefined.
const originOf = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
};

// The deployment's own origin for this request: its scheme and the Host the
// browser addressed (which a page cannot forge).
const expectedOrigin = (
  settings: ConsoleOriginSettings,
  signals: OriginSignals,
) =>
  signals.host === undefined
    ? undefined
    : originOf(`${deploymentScheme(settings, signals)}//${signals.host}`);

// Whether a cookie-authenticated request comes from the deployment or a
// trusted Console origin. With an Origin header (every cross-origin request,
// and a same-origin one that is not a GET or HEAD), its full origin, scheme
// included, must match; without one (a same-origin GET), the browser's
// Sec-Fetch-Site must say same-origin. Browsers send no Sec-Fetch-Site over
// plain http to a host other than localhost, so there the Console's own
// header stands in for it. A request with none of these is refused.
export const isSameOrTrustedOrigin = (
  settings: ConsoleOriginSettings,
  signals: OriginSignals,
): boolean => {
  if (signals.origin === undefined)
    return signals.secFetchSite === undefined
      ? signals.consoleHeader
      : signals.secFetchSite === "same-origin";
  const origin = originOf(signals.origin);
  return (
    origin !== undefined &&
    (origin === expectedOrigin(settings, signals) ||
      settings.trustedOrigins.includes(origin))
  );
};
