import { AdminApiError, errorFromResponse } from "./errors";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface TransportOptions {
  /** The gateway's origin; empty for the Console's own origin. */
  origin: string;
  /** Injected in tests; defaults to the global `fetch`. */
  fetch?: Fetch;
  /** Called once per 401 answer, before the request rejects. */
  onUnauthorized?: () => void;
}

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RequestOptions {
  signal?: AbortSignal;
}

export type Send = <T>(
  method: Method,
  path: string,
  body?: unknown,
  options?: RequestOptions,
) => Promise<T>;

/** Path segments are encoded one by one: ids are user data. */
export function path(
  strings: TemplateStringsArray,
  ...segments: string[]
): string {
  return strings.reduce(
    (built, part, index) =>
      built +
      part +
      (index < segments.length
        ? encodeURIComponent(segments[index] as string)
        : ""),
    "",
  );
}

/**
 * Sends one Admin API request with the Console session cookie and decodes its
 * JSON answer; a refusal rejects with `AdminApiError`.
 */
export function createTransport(options: TransportOptions): Send {
  const doFetch: Fetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return async <T>(
    method: Method,
    route: string,
    body?: unknown,
    requestOptions?: RequestOptions,
  ) => {
    const response = await doFetch(`${options.origin}/admin/v1${route}`, {
      method,
      credentials: "include",
      signal: requestOptions?.signal,
      // x-kithwire-console proves to the gateway that the Console sent this
      // (its CSRF check; browsers send no Sec-Fetch-Site over plain http).
      headers:
        body === undefined
          ? { accept: "application/json", "x-kithwire-console": "1" }
          : {
              accept: "application/json",
              "content-type": "application/json",
              "x-kithwire-console": "1",
            },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const error = await errorFromResponse(response);
      if (error.isUnauthorized) options.onUnauthorized?.();
      throw error;
    }
    return (await decodeBody(response)) as T;
  };
}

async function decodeBody(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new AdminApiError(response.status, "The gateway answered non-JSON");
  }
}
