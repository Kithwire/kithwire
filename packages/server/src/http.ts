import { apiErrorOf, retryAfterSeconds } from "./api-error";
import { ShapeError } from "./checks";
import {
  type FailedRequest,
  KithwireAbortError,
  KithwireNetworkError,
  KithwireResponseError,
  KithwireTimeoutError,
} from "./errors";
import { ROUTES } from "./generated/admin-api";
import {
  IDEMPOTENT,
  type OperationId,
  type WireBody,
  type WirePath,
  type WireQuery,
  type WireSuccess,
} from "./operations";
import {
  type RetryOptions,
  type RetryPolicy,
  resolveRetryPolicy,
  retryDelayMs,
} from "./retry";
import type { Decoder } from "./wire";

/** What this SDK asks of `fetch`; the platform's own `fetch` satisfies it. */
export type FetchLike = (
  url: string,
  init: FetchRequest,
) => Promise<FetchResponse>;

export interface FetchRequest {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

export interface FetchResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface KithwireServerOptions {
  /** The gateway's origin, such as `https://chat.example.com`. */
  baseUrl: string;
  /** An API key of the Application (`kithwire_sk_…`). Server-side only. */
  apiKey: string;
  applicationId: string;
  /** Defaults to the platform's `fetch`. */
  fetch?: FetchLike;
  /**
   * How long a call may take in all: every attempt and every wait between
   * them. When it passes, the call rejects with KithwireTimeoutError. Default 30 000 ms.
   */
  timeoutMs?: number;
  /**
   * How long one attempt may wait for its answer. A request that is safe to
   * repeat is then tried again, while the call's `timeoutMs` allows; one that
   * is sent once rejects with KithwireTimeoutError. Default 10 000 ms.
   */
  attemptTimeoutMs?: number;
  retry?: RetryOptions;
}

/** What one call may set for itself; the last argument of every method. */
export interface RequestOptions {
  /**
   * Abandons the call when it aborts: the request in flight is aborted, a wait
   * before a retry ends, and the call rejects at once with KithwireAbortError
   * carrying the signal's reason.
   */
  signal?: AbortSignal;
  /** Bounds this call, attempts and waits together, instead of the client's `timeoutMs`. */
  timeoutMs?: number;
  /** Bounds each attempt of this call instead of the client's `attemptTimeoutMs`. */
  attemptTimeoutMs?: number;
  /**
   * The `X-Request-Id` of this call (of every page, for a `listAll`), in place
   * of a generated one: 1 to 128 visible ASCII characters. The gateway logs
   * and audits the request under it.
   */
  requestId?: string;
}

/** Everything the client reads from its environment; tests substitute these. */
export interface KithwireServerDeps {
  /** Runs `callback` after `ms`; the returned function cancels it. */
  schedule(callback: () => void, ms: number): () => void;
  now(): number;
  /** In [0, 1): the jitter of a retry's backoff. */
  random(): number;
  /** A new `X-Request-Id`. */
  uuid(): string;
}

export const resolveDeps = (
  deps: Partial<KithwireServerDeps> = {},
): KithwireServerDeps => ({
  schedule:
    deps.schedule ??
    ((callback, ms) => {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    }),
  now: deps.now ?? (() => Date.now()),
  random: deps.random ?? (() => Math.random()),
  uuid: deps.uuid ?? (() => globalThis.crypto.randomUUID()),
});

/** The path parameters, query and JSON body of one operation, as the wire types name them. */
export type AdminRequest<Id extends OperationId> = {
  readonly params: WirePath<Id>;
} & ([WireQuery<Id>] extends [never]
  ? { readonly query?: undefined }
  : { readonly query?: WireQuery<Id> }) &
  ([WireBody<Id>] extends [undefined]
    ? { readonly body?: undefined }
    : { readonly body: WireBody<Id> });

/** Calls one Admin API operation of the client's Application. */
export interface AdminHttp {
  /**
   * `request` is built when the call starts, so that whatever it refuses (a
   * timestamp that names no instant) rejects the call instead of throwing
   * out of the method.
   */
  call<Id extends OperationId, Domain>(
    id: Id,
    request: () => AdminRequest<Id>,
    decoder: Decoder<WireSuccess<Id>, Domain>,
    options: RequestOptions | undefined,
  ): Promise<Domain>;
  /** The client's clock, in milliseconds since the epoch. */
  now(): number;
}

interface LooseRequest {
  readonly params: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

interface Settings {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly applicationId: string;
  readonly fetch: FetchLike;
  readonly timeoutMs: number;
  readonly attemptTimeoutMs: number;
  readonly retry: RetryPolicy;
}

const required = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value.trim() === "")
    throw new TypeError(`createKithwireServer: ${name} is required`);
  return value;
};

const positive = (
  value: number | undefined,
  fallback: number,
  name: string,
  where: string,
): number => {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0)
    throw new TypeError(`${where}: ${name} must be a positive number`);
  return value;
};

function resolveSettings(options: KithwireServerOptions): Settings {
  const where = "createKithwireServer";
  return {
    baseUrl: required(options.baseUrl, "baseUrl").replace(/\/+$/, ""),
    apiKey: required(options.apiKey, "apiKey"),
    applicationId: required(options.applicationId, "applicationId"),
    // Looked up per call, so a fetch installed later still applies.
    fetch: options.fetch ?? ((url, init) => globalThis.fetch(url, init)),
    timeoutMs: positive(options.timeoutMs, 30_000, "timeoutMs", where),
    attemptTimeoutMs: positive(
      options.attemptTimeoutMs,
      10_000,
      "attemptTimeoutMs",
      where,
    ),
    retry: resolveRetryPolicy(options.retry),
  };
}

// The gateway keeps 128 characters of a request id; a header value takes no
// control character.
const REQUEST_ID = /^[\x21-\x7e]{1,128}$/;

const requestIdOf = (given: string | undefined, generate: () => string) => {
  if (given === undefined) return generate();
  if (typeof given !== "string" || !REQUEST_ID.test(given))
    throw new TypeError(
      "Kithwire Admin API: requestId must be 1 to 128 visible ASCII characters",
    );
  return given;
};

const pathOf = (template: string, params: Readonly<Record<string, string>>) =>
  template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name];
    if (typeof value !== "string" || value === "")
      throw new TypeError(`Kithwire Admin API: ${name} is required`);
    return encodeURIComponent(value);
  });

const queryOf = (query: LooseRequest["query"] = {}) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    if (value !== undefined) search.set(name, value);
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
};

// Undefined for text that is not JSON.
const parsed = (text: string): unknown => {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
};

const successOf = (
  status: number,
  text: string,
  request: FailedRequest,
): Answer => {
  if (status === 204 || text === "") return { status, body: undefined };
  const body = parsed(text);
  if (body === undefined)
    throw new KithwireResponseError(status, "not JSON", request);
  return { status, body };
};

/** One call: what it sends, and what bounds it. */
interface Call {
  readonly request: FailedRequest;
  readonly url: string;
  readonly body: string | undefined;
  readonly policy: RetryPolicy;
  readonly signal: AbortSignal | undefined;
  readonly timeoutMs: number;
  readonly attemptTimeoutMs: number;
  /** When the whole call ends, on the client's clock. */
  readonly deadline: number;
}

interface Exchange {
  readonly status: number;
  readonly text: string;
  readonly retryAfter: string | null;
}

const exchange = async (
  call: Call,
  settings: Settings,
  signal: AbortSignal,
): Promise<Exchange> => {
  const { request, body } = call;
  const response = await settings.fetch(call.url, {
    method: request.method,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${settings.apiKey}`,
      "X-Request-Id": request.requestId,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body }),
    signal,
  });
  return {
    status: response.status,
    text: await response.text(),
    retryAfter: response.headers.get("retry-after"),
  };
};

const ELAPSED = Symbol("elapsed");

/**
 * `work`'s outcome, or ELAPSED once `ms` have passed, or a rejection with
 * KithwireAbortError when the caller's signal aborts: whichever comes first.
 * `work` gets a signal that aborts with the other two, and they settle the
 * result by themselves, so work that ignores its signal cannot hold the call.
 */
function bounded<Result>(
  call: Call,
  ms: number,
  deps: KithwireServerDeps,
  work: (signal: AbortSignal) => Promise<Result>,
): Promise<Result | typeof ELAPSED> {
  const { signal, request } = call;
  if (signal?.aborted)
    return Promise.reject(new KithwireAbortError(request, signal.reason));
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let cancelTimer = (): void => {};
    const onAbort = () =>
      settle(() => {
        controller.abort(signal?.reason);
        reject(new KithwireAbortError(request, signal?.reason));
      });
    const settle = (act: () => void) => {
      cancelTimer();
      signal?.removeEventListener("abort", onAbort);
      act();
    };
    cancelTimer = deps.schedule(
      () =>
        settle(() => {
          controller.abort();
          resolve(ELAPSED);
        }),
      ms,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    work(controller.signal).then(
      (result) => settle(() => resolve(result)),
      (cause: unknown) => settle(() => reject(cause)),
    );
  });
}

// One attempt: the success status and body, or the error its outcome names.
async function attempt(
  call: Call,
  settings: Settings,
  deps: KithwireServerDeps,
): Promise<Answer> {
  const { request } = call;
  const left = call.deadline - deps.now();
  // The attempt ends at its own bound, or with the call when that is sooner.
  const endsWithCall = left <= call.attemptTimeoutMs;
  const bound = endsWithCall ? Math.max(0, left) : call.attemptTimeoutMs;
  const answered = await bounded(call, bound, deps, (signal) =>
    exchange(call, settings, signal).catch((cause: unknown) => {
      throw new KithwireNetworkError(request, cause);
    }),
  );
  if (answered === ELAPSED)
    throw new KithwireTimeoutError(
      endsWithCall ? call.timeoutMs : call.attemptTimeoutMs,
      request,
    );
  const { status, text } = answered;
  if (status >= 200 && status < 300) return successOf(status, text, request);
  const retryAfter = retryAfterSeconds(answered.retryAfter, deps.now());
  throw apiErrorOf({ status, body: parsed(text), retryAfter }, request);
}

const never = (): Promise<never> => new Promise(() => {});

// Repeats the attempt while its failure is one the policy retries and the
// call has time left for the wait.
async function withRetries(
  call: Call,
  settings: Settings,
  deps: KithwireServerDeps,
): Promise<Answer> {
  for (let retried = 0; ; retried++) {
    try {
      return await attempt(call, settings, deps);
    } catch (error) {
      const delay = retryDelayMs(error, retried, call.policy, deps.random);
      if (delay === undefined) throw error;
      // Waiting past the end of the call would only replace this failure
      // with a timeout that says less.
      if (deps.now() + delay >= call.deadline) throw error;
      await bounded(call, delay, deps, never);
    }
  }
}

// What one call sends and what bounds it; refuses options that mean nothing.
function callOf(
  id: OperationId,
  { params, query, body }: LooseRequest,
  options: RequestOptions,
  settings: Settings,
  deps: KithwireServerDeps,
): Call {
  const where = "Kithwire Admin API";
  const route = ROUTES[id];
  const path = pathOf(route.path, { ...params, app: settings.applicationId });
  const timeoutMs = positive(
    options.timeoutMs,
    settings.timeoutMs,
    "timeoutMs",
    where,
  );
  return {
    request: {
      method: route.method,
      path,
      requestId: requestIdOf(options.requestId, deps.uuid),
    },
    url: settings.baseUrl + path + queryOf(query),
    body: body === undefined ? undefined : JSON.stringify(body),
    policy: IDEMPOTENT[id]
      ? settings.retry
      : { ...settings.retry, maxRetries: 0 },
    signal: options.signal,
    timeoutMs,
    attemptTimeoutMs: positive(
      options.attemptTimeoutMs,
      settings.attemptTimeoutMs,
      "attemptTimeoutMs",
      where,
    ),
    deadline: deps.now() + timeoutMs,
  };
}

export function createAdminHttp(
  options: KithwireServerOptions,
  deps: KithwireServerDeps,
): AdminHttp {
  const settings = resolveSettings(options);

  // The typed signature is what callers see; the body works on the wire's
  // plain strings and JSON, which every operation's types reduce to.
  function call<Id extends OperationId, Domain>(
    id: Id,
    request: () => AdminRequest<Id>,
    decoder: Decoder<WireSuccess<Id>, Domain>,
    options: RequestOptions | undefined,
  ): Promise<Domain>;
  async function call(
    id: OperationId,
    request: () => LooseRequest,
    decoder: Decoder<unknown, unknown>,
    options: RequestOptions = {},
  ): Promise<unknown> {
    const sent = callOf(id, request(), options, settings, deps);
    const answer = await withRetries(sent, settings, deps);
    try {
      return decoder.convert(decoder.check(answer.body, "body"));
    } catch (error) {
      if (!(error instanceof ShapeError)) throw error;
      throw new KithwireResponseError(
        answer.status,
        error.message,
        sent.request,
      );
    }
  }

  return { call, now: deps.now };
}
