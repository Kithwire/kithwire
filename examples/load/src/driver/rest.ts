import type { DriverContext } from "./context";

export interface RestResult<T> {
  status: number;
  body: T | undefined;
  ms: number;
}

/** A timed client REST call; any non-2xx is counted as an error under its status. */
export async function restGet<T>(
  context: DriverContext,
  token: string,
  path: string,
): Promise<RestResult<T>> {
  const { config, stats, now } = context;
  const started = now();
  let status: number;
  let body: T | undefined;
  try {
    const response = await fetch(config.httpUrl + path, {
      headers: { Authorization: `Bearer ${token}` },
    });
    status = response.status;
    body = response.ok ? ((await response.json()) as T) : undefined;
    if (!response.ok) await response.body?.cancel();
  } catch {
    status = 0;
  }
  stats.tick("rest");
  stats.count("rest.requests");
  if (status < 200 || status >= 300) stats.error(`rest.${status}`);
  return { status, body, ms: now() - started };
}
