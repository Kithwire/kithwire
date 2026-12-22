// Every failure of a call is a KithwireError with a `code`, so callers tell them
// apart by code or by guard instead of by message text.

/** The request a failure belongs to. */
export interface FailedRequest {
  readonly method: string;
  /** The path without its query, which may hold search text. */
  readonly path: string;
  /** The `X-Request-Id` the gateway logged and audited the request under. */
  readonly requestId: string;
}

/** The codes of an error status, by the class that carries each. */
export type KithwireApiErrorCode =
  | "bad_request"
  | "channel_full"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "service_unavailable"
  | "server_error"
  | "unexpected_status";

/** Every `code` a KithwireError can carry. */
export type KithwireErrorCode =
  | KithwireApiErrorCode
  | "timeout"
  | "network"
  | "invalid_response"
  | "aborted";

// A registered symbol is the same value in every copy of this package a
// process holds (one imported, one required, two versions), so an error made
// by one copy is recognised by the guards of another. `instanceof` is not.
const BRAND = Symbol.for("@kithwire/server/KithwireError");

export abstract class KithwireError extends Error {
  abstract readonly code: KithwireErrorCode;
  readonly method: string;
  readonly path: string;
  readonly requestId: string;

  protected constructor(
    message: string,
    request: FailedRequest,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.method = request.method;
    this.path = request.path;
    this.requestId = request.requestId;
    Object.defineProperty(this, BRAND, { value: true });
  }
}

/** What an error response carries besides its request. */
export interface ApiErrorDetails {
  readonly status: number;
  /** The gateway's `error` text, or `HTTP <status>` when the body had none. */
  readonly message: string;
  /** The decoded JSON body; undefined when it was not JSON. */
  readonly body: unknown;
  /** Seconds from `Retry-After`, when the response carried one. */
  readonly retryAfter: number | undefined;
}

/** The gateway (or a proxy in front of it) answered with an error status. */
export class KithwireApiError extends KithwireError {
  override name = "KithwireApiError";
  readonly code: KithwireApiErrorCode;
  readonly status: number;
  readonly body: unknown;
  readonly retryAfter: number | undefined;

  constructor(
    code: KithwireApiErrorCode,
    details: ApiErrorDetails,
    request: FailedRequest,
  ) {
    super(details.message, request);
    this.code = code;
    this.status = details.status;
    this.body = details.body;
    this.retryAfter = details.retryAfter;
  }
}

/** 400: the request is not one the Admin API accepts. */
export class KithwireBadRequestError extends KithwireApiError {
  override name = "KithwireBadRequestError";
  declare readonly code: "bad_request" | "channel_full";

  constructor(
    details: ApiErrorDetails,
    request: FailedRequest,
    code: "bad_request" | "channel_full" = "bad_request",
  ) {
    super(code, details, request);
  }
}

/** 400 with `max_members`: the Channel is at its member limit. */
export class KithwireChannelFullError extends KithwireBadRequestError {
  override name = "KithwireChannelFullError";
  declare readonly code: "channel_full";

  constructor(
    readonly maxMembers: number,
    details: ApiErrorDetails,
    request: FailedRequest,
  ) {
    super(details, request, "channel_full");
  }
}

/** 401: the API key is unknown, revoked or expired. */
export class KithwireUnauthorizedError extends KithwireApiError {
  override name = "KithwireUnauthorizedError";
  declare readonly code: "unauthorized";

  constructor(details: ApiErrorDetails, request: FailedRequest) {
    super("unauthorized", details, request);
  }
}

/** 403: the API key lacks the grant, or the gateway refuses the action (a disabled User's session). */
export class KithwireForbiddenError extends KithwireApiError {
  override name = "KithwireForbiddenError";
  declare readonly code: "forbidden";

  constructor(details: ApiErrorDetails, request: FailedRequest) {
    super("forbidden", details, request);
  }
}

/** 404: the Application, User, Channel, Message, session or key does not exist. */
export class KithwireNotFoundError extends KithwireApiError {
  override name = "KithwireNotFoundError";
  declare readonly code: "not_found";

  constructor(details: ApiErrorDetails, request: FailedRequest) {
    super("not_found", details, request);
  }
}

/** 409: another resource already holds what the request names. */
export class KithwireConflictError extends KithwireApiError {
  override name = "KithwireConflictError";
  declare readonly code: "conflict";

  constructor(details: ApiErrorDetails, request: FailedRequest) {
    super("conflict", details, request);
  }
}

/** 429: too many requests; `retryAfter` says when to try again, if known. */
export class KithwireRateLimitedError extends KithwireApiError {
  override name = "KithwireRateLimitedError";
  declare readonly code: "rate_limited";

  constructor(details: ApiErrorDetails, request: FailedRequest) {
    super("rate_limited", details, request);
  }
}

/**
 * No answer arrived within `timeoutMs`: the bound of the attempt, or of the
 * whole call when that ended first. The request may still have been applied.
 */
export class KithwireTimeoutError extends KithwireError {
  override name = "KithwireTimeoutError";
  readonly code = "timeout";

  constructor(
    readonly timeoutMs: number,
    request: FailedRequest,
  ) {
    super(
      `${request.method} ${request.path} got no answer within ${timeoutMs} ms`,
      request,
    );
  }
}

/** The request produced no response (DNS, a refused or reset connection, TLS). */
export class KithwireNetworkError extends KithwireError {
  override name = "KithwireNetworkError";
  readonly code = "network";

  constructor(request: FailedRequest, cause: unknown) {
    super(`${request.method} ${request.path} failed: no response`, request, {
      cause,
    });
  }
}

/** A success response whose body is not what the Admin API documents. */
export class KithwireResponseError extends KithwireError {
  override name = "KithwireResponseError";
  readonly code = "invalid_response";

  constructor(
    readonly status: number,
    detail: string,
    request: FailedRequest,
  ) {
    super(
      `${request.method} ${request.path} answered ${status} with an unexpected body: ${detail}`,
      request,
    );
  }
}

/**
 * The caller's `signal` aborted the call, in flight or between attempts.
 * `reason` is the signal's reason (also the `cause`): what the caller passed
 * to `abort()`, or the `TimeoutError` of an `AbortSignal.timeout()`. The
 * request may still have been applied.
 */
export class KithwireAbortError extends KithwireError {
  override name = "KithwireAbortError";
  readonly code = "aborted";
  readonly reason: unknown;

  constructor(request: FailedRequest, reason: unknown) {
    super(`${request.method} ${request.path} was aborted`, request, {
      cause: reason,
    });
    this.reason = reason;
  }
}

/** The class each code belongs to. */
export interface KithwireErrorByCode {
  bad_request: KithwireBadRequestError;
  channel_full: KithwireChannelFullError;
  unauthorized: KithwireUnauthorizedError;
  forbidden: KithwireForbiddenError;
  not_found: KithwireNotFoundError;
  conflict: KithwireConflictError;
  rate_limited: KithwireRateLimitedError;
  service_unavailable: KithwireApiError;
  server_error: KithwireApiError;
  unexpected_status: KithwireApiError;
  timeout: KithwireTimeoutError;
  network: KithwireNetworkError;
  invalid_response: KithwireResponseError;
  aborted: KithwireAbortError;
}

const API_CODES: { readonly [Code in KithwireApiErrorCode]: true } = {
  bad_request: true,
  channel_full: true,
  unauthorized: true,
  forbidden: true,
  not_found: true,
  conflict: true,
  rate_limited: true,
  service_unavailable: true,
  server_error: true,
  unexpected_status: true,
};

const branded = (error: unknown): error is KithwireError =>
  typeof error === "object" &&
  error !== null &&
  Reflect.get(error, BRAND) === true;

/**
 * Whether a caught value is a failure of a call of this SDK and, given a
 * `code`, that failure exactly (`"bad_request"` does not match a full
 * Channel, which is `"channel_full"`). Unlike `instanceof`, it holds when the
 * error was made by another copy of this package in the same process.
 */
export function isKithwireError(error: unknown): error is KithwireError;
export function isKithwireError<Code extends KithwireErrorCode>(
  error: unknown,
  code: Code,
): error is KithwireErrorByCode[Code];
export function isKithwireError(
  error: unknown,
  code?: KithwireErrorCode,
): boolean {
  return branded(error) && (code === undefined || error.code === code);
}

/** Whether a caught value is an error status the gateway (or a proxy) answered with. */
export const isKithwireApiError = (error: unknown): error is KithwireApiError =>
  branded(error) && error.code in API_CODES;
