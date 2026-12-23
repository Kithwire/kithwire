// Entity pages route by query string (`/channels/?app=a&id=c`): a static
// export cannot prerender dynamic segments for ids it does not know.

export type Section =
  | "application"
  | "api-keys"
  | "webhooks"
  | "push"
  | "users"
  | "channels"
  | "conversation"
  | "audit";

export interface Href {
  pathname: string;
  query?: Record<string, string>;
}

export const CONSOLE_BASE_PATH = "/console";

export const routes = {
  home: (): Href => ({ pathname: "/" }),
  signIn: (next?: string): Href => ({
    pathname: "/sign-in/",
    ...(next ? { query: { next } } : {}),
  }),
  operators: (): Href => ({ pathname: "/operators/" }),
  /** The deployment audit log (owner only): rows of no Application. */
  deploymentAudit: (): Href => ({ pathname: "/deployment-audit/" }),
  section: (section: Section, app: string, id?: string): Href => ({
    pathname: `/${section}/`,
    query: id === undefined ? { app } : { app, id },
  }),
};

/** The URL of a route for `router.push`; `Link` takes the object itself. */
export function toUrl(href: Href): string {
  const query = new URLSearchParams(href.query).toString();
  return query === "" ? href.pathname : `${href.pathname}?${query}`;
}

const ORIGIN_PLACEHOLDER = "http://console.local";

const KNOWN_CONSOLE_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/application/",
  "/api-keys/",
  "/webhooks/",
  "/push/",
  "/users/",
  "/channels/",
  "/conversation/",
  "/audit/",
  "/operators/",
  "/deployment-audit/",
]);

/**
 * Validates a `?next=` redirect target so sign-in only returns to a safe
 * relative Console path under `/console` (no open redirect, protocol-relative
 * URL, path traversal, repeated `/console` prefix, unknown route, or auth
 * loop). Returns the basePath-stripped path for Next's `router.replace`, or
 * `null` when invalid.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw || raw.includes("\\") || /[\u0000-\u001f\u007f]/.test(raw)) {
    return null;
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, ORIGIN_PLACEHOLDER);
  } catch {
    return null;
  }
  if (parsed.origin !== ORIGIN_PLACEHOLDER) return null;
  if (
    parsed.pathname !== CONSOLE_BASE_PATH &&
    !parsed.pathname.startsWith(`${CONSOLE_BASE_PATH}/`)
  ) {
    return null;
  }
  const strippedPath = parsed.pathname.slice(CONSOLE_BASE_PATH.length) || "/";
  if (
    strippedPath.startsWith("//") ||
    strippedPath === CONSOLE_BASE_PATH ||
    strippedPath.startsWith(`${CONSOLE_BASE_PATH}/`)
  ) {
    return null;
  }
  const normalizedPath = strippedPath.endsWith("/")
    ? strippedPath
    : `${strippedPath}/`;
  if (!KNOWN_CONSOLE_PATHS.has(normalizedPath)) {
    return null;
  }
  return `${normalizedPath}${parsed.search}`;
}

/**
 * Encodes the current Console location as a `/console/...` `next` query value
 * for 401 redirects, omitting the home page and auth routes.
 */
export function buildNextParam(
  pathname: string,
  search = "",
): string | undefined {
  const withBase =
    pathname === CONSOLE_BASE_PATH ||
    pathname.startsWith(`${CONSOLE_BASE_PATH}/`)
      ? pathname
      : `${CONSOLE_BASE_PATH}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
  const candidate = `${withBase}${search}`;
  const safe = safeNextPath(candidate);
  if (safe === null || safe === "/") return undefined;
  return candidate;
}
