import { AuthError } from "@kithwire/chat-core";

/** Asks the local example backend for a Kithwire-issued session. No service secret enters the caller. */
export async function fetchDemoSession(
  tokenBackendUrl: string,
  userId: string,
): Promise<string> {
  const response = await fetch(new URL("/session", tokenBackendUrl).href, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: userId }),
  });
  if (response.status === 401) throw new AuthError();
  if (!response.ok)
    throw new Error(`Demo session endpoint answered ${response.status}`);
  const body: unknown = await response.json();
  const token = (body as { token?: unknown } | null)?.token;
  if (typeof token !== "string" || token === "")
    throw new Error("Demo session endpoint returned no token");
  return token;
}
