import { createAuthClient } from "better-auth/react";
import type { Fetch, RequestOptions } from "../api/request";

export type SetPasswordResult =
  | { ok: true }
  | {
      ok: false;
      kind: "invalid_token" | "rate_limited" | "transient";
      message?: string;
    };

export type SessionCheckResult =
  | { status: "active"; userId?: string }
  | { status: "expired" }
  | { status: "transient_error" };

/** Operator sign-in through the gateway's `/api/auth` (Better Auth). */
export interface ConsoleAuth {
  /** Signs in with email and password; resolves to an error message or null. */
  signIn(email: string, password: string): Promise<string | null>;
  /** Sets a password from the token of a set-password link with error classification. */
  setPassword(token: string, newPassword: string): Promise<SetPasswordResult>;
  /** Touches Better Auth's session check to extend active 7-day rolling sessions. */
  getSession(options?: RequestOptions): Promise<SessionCheckResult>;
  signOut(): Promise<void>;
}

/**
 * The Better Auth client for the gateway's `/api/auth`, created on first use
 * in the browser, where the Console's own origin is known.
 */
export function createConsoleAuth({
  origin,
  fetch,
}: {
  /** The gateway's origin; empty for the Console's own origin. */
  origin: string;
  /** Injected in tests; the browser's `fetch` otherwise. */
  fetch?: Fetch;
}): ConsoleAuth {
  const doFetch: Fetch =
    fetch ?? ((input, init) => globalThis.fetch(input, init));
  let client: ReturnType<typeof createAuthClient> | undefined;
  const resolveOrigin = () => origin || window.location.origin;
  const authClient = () => {
    client ??= createAuthClient({
      baseURL: resolveOrigin(),
      basePath: "/api/auth",
      fetchOptions: fetch && {
        customFetchImpl: (input, init) =>
          fetch(input instanceof Request ? input.url : String(input), init),
      },
    });
    return client;
  };
  return {
    signIn: async (email, password) => {
      const { error } = await authClient().signIn.email({ email, password });
      return error ? (error.message ?? "") : null;
    },
    setPassword: async (token, newPassword) => {
      try {
        const { error } = await authClient().resetPassword({
          token,
          newPassword,
        });
        if (!error) return { ok: true };
        const status = error.status;
        if (status === 429) {
          return {
            ok: false,
            kind: "rate_limited",
            message: error.message ?? undefined,
          };
        }
        if (status !== undefined && status >= 500) {
          return {
            ok: false,
            kind: "transient",
            message: error.message ?? undefined,
          };
        }
        return {
          ok: false,
          kind: "invalid_token",
          message: error.message ?? undefined,
        };
      } catch {
        return { ok: false, kind: "transient" };
      }
    },
    getSession: async (options) => {
      try {
        const response = await doFetch(
          `${resolveOrigin()}/api/auth/get-session`,
          {
            method: "GET",
            credentials: "include",
            signal: options?.signal,
            headers: {
              accept: "application/json",
              "x-kithwire-console": "1",
            },
          },
        );
        if (response.status === 401) {
          return { status: "expired" };
        }
        if (!response.ok) {
          return { status: "transient_error" };
        }
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          return { status: "transient_error" };
        }
        if (body === null || typeof body !== "object") {
          return { status: "expired" };
        }
        const record = body as Record<string, unknown>;
        const session =
          typeof record.session === "object" && record.session !== null
            ? (record.session as Record<string, unknown>)
            : null;
        const user =
          typeof record.user === "object" && record.user !== null
            ? (record.user as Record<string, unknown>)
            : null;
        if (!session || !user) {
          return { status: "expired" };
        }
        const userId =
          typeof user.id === "string"
            ? user.id
            : typeof session.userId === "string"
              ? session.userId
              : undefined;
        return { status: "active", userId };
      } catch {
        return { status: "transient_error" };
      }
    },
    signOut: async () => {
      await authClient().signOut();
    },
  };
}
