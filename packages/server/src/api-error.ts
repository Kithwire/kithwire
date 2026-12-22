import { isRecord } from "./checks";
import {
  type ApiErrorDetails,
  type FailedRequest,
  KithwireApiError,
  KithwireBadRequestError,
  KithwireChannelFullError,
  KithwireConflictError,
  KithwireForbiddenError,
  KithwireNotFoundError,
  KithwireRateLimitedError,
  KithwireUnauthorizedError,
} from "./errors";

const fieldOf = (body: unknown, name: string): unknown =>
  isRecord(body) ? body[name] : undefined;

/** `Retry-After` as seconds from `now`: a number of seconds or an HTTP date. */
export function retryAfterSeconds(
  header: string | null,
  now: number,
): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - now) / 1000);
}

/** The error an error status answers with: the class its status names. */
export function apiErrorOf(
  response: { status: number; body: unknown; retryAfter: number | undefined },
  request: FailedRequest,
): KithwireApiError {
  const text = fieldOf(response.body, "error");
  const details: ApiErrorDetails = {
    ...response,
    message: typeof text === "string" ? text : `HTTP ${response.status}`,
  };
  const maxMembers = fieldOf(response.body, "max_members");
  switch (response.status) {
    case 400:
      return typeof maxMembers === "number"
        ? new KithwireChannelFullError(maxMembers, details, request)
        : new KithwireBadRequestError(details, request);
    case 401:
      return new KithwireUnauthorizedError(details, request);
    case 403:
      return new KithwireForbiddenError(details, request);
    case 404:
      return new KithwireNotFoundError(details, request);
    case 409:
      return new KithwireConflictError(details, request);
    case 429:
      return new KithwireRateLimitedError(details, request);
    case 503:
      return new KithwireApiError("service_unavailable", details, request);
    default:
      return new KithwireApiError(
        response.status >= 500 ? "server_error" : "unexpected_status",
        details,
        request,
      );
  }
}
