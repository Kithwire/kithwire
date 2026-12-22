import type { Fetch } from "@/api/request";

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  credentials: RequestCredentials | undefined;
  headers: Record<string, string>;
}

type Reply = { status: number; body?: unknown } | unknown;
// A handler may answer later: the request stays open until its promise settles.
type Handler = (request: RecordedRequest) => Reply | Promise<Reply>;

const isReply = (value: unknown): value is { status: number; body?: unknown } =>
  typeof value === "object" &&
  value !== null &&
  "status" in value &&
  typeof value.status === "number";

/**
 * An in-memory Admin API: routes are "METHOD /path" (without `/admin/v1` and
 * the query string). It records every request it answers; an unknown route
 * answers 404 `{ error }` like the gateway.
 */
export function fakeAdminApi(routes: Record<string, Handler | unknown>) {
  const requests: RecordedRequest[] = [];
  const fetch: Fetch = async (input, init) => {
    const url = new URL(input, "http://console.test");
    const path = url.pathname.replace(/^\/admin\/v1/, "");
    const method = init?.method ?? "GET";
    const request: RecordedRequest = {
      method,
      path,
      query: url.searchParams,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      credentials: init?.credentials,
      headers: Object.fromEntries(new Headers(init?.headers)),
    };
    requests.push(request);
    const route = routes[`${method} ${path}`];
    const answer = await (typeof route === "function"
      ? (route as Handler)(request)
      : route);
    if (answer === undefined)
      return Response.json({ error: "Not found" }, { status: 404 });
    if (isReply(answer))
      return answer.body === undefined
        ? new Response(null, { status: answer.status })
        : Response.json(answer.body, { status: answer.status });
    return Response.json(answer);
  };
  return { fetch, requests };
}
