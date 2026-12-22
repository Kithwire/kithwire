import { Cause, Effect } from "effect";

const ERROR_CLASSES = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "SchemaError",
  "NoSuchElementError",
  "SqlError",
  "ConnectionError",
  "AuthenticationError",
  "AuthorizationError",
  "SqlSyntaxError",
  "UniqueViolation",
  "ConstraintError",
  "DeadlockError",
  "SerializationError",
  "TransactionError",
  "StatementTimeoutError",
  "UnknownError",
  "SocketError",
  "SocketReadError",
  "SocketWriteError",
  "SocketOpenError",
  "SocketUpgradeError",
  "SocketCloseError",
  "LockTimeoutError",
  "PgTypesCodecError",
  "TimeoutError",
  "ObjectStorageError",
]);

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
]);
const OPERATIONS = new Set([
  "connect",
  "query",
  "acquire",
  "transaction",
  "commit",
  "rollback",
  "decode",
  "encode",
  "head",
  "copy",
  "remove",
]);
// An allowlist, not a pattern: a stack is untrusted text, so only the names of
// gateway files are echoed (test/failure-cause.test.ts).
const SOURCE_FILES = new Set([
  "access",
  "session-revocation",
  "capability-refresh",
  "session-auth",
  "keys",
  "api-keys",
  "api-key-usage",
  "admin-audit-log",
  "admin-authorization-layer",
  "admin-actor",
  "operators",
  "operator-auth",
  "owner-bootstrap",
  "identities",
  "sessions",
  "channels",
  "participants",
  "messages",
  "attachments",
  "upload-reservations",
  "upload-reservation-queries",
  "upload-cleanup",
  "upload-confirmation",
  "upload-refusals",
  "object-storage",
  "repository-call",
  "postgres-client",
  "pg-codecs",
  "pg-listener",
  "listener-session",
  "listener-gap",
  "membership-recheck",
  "read-receipts",
  "failure-cause",
  "broadcast-delivery",
  "connections",
  "connection-setup",
  "connection-registration",
  "connection-record",
  "socket-runtime",
  "setup-attempt",
  "upgrade-handler",
  "frame-dispatcher",
  "frame-receiver",
  "frame-decoder",
  "presence",
  "notifier",
  "fanout-retry",
  "listener-feeds",
  "sync-request",
  "membership-fanout",
  "message-fanout",
  "webhook-endpoints",
  "webhook-deliveries",
  "delivery",
  "delivery-worker",
  "destination",
  "transport",
]);

function frameLocation(frame: string) {
  const source = frame.match(
    /(packages\/gateway\/src\/(?:(?:auth|auth\/operators|db|fanout|observability|presence|rate-limit|s3|user-profile|validation|ws|ws\/handlers|rest\/api|rest\/server|webhooks)\/)?([A-Za-z-]+)\.ts):(\d+):(\d+)/,
  );
  if (source)
    return SOURCE_FILES.has(source[2]!)
      ? `${source[1]}:${source[3]}:${source[4]}`
      : `gateway/source:${source[3]}:${source[4]}`;
  const bundle = frame.match(/(dist\/index\.[cm]?js:\d+:\d+)/);
  if (bundle) return bundle[1];
  const driver = frame.match(
    /@effect\/sql-pg\/(?:dist|src)\/(PgConnection|PgPool|PgTypes)\.[cm]?[jt]s:(\d+):(\d+)/,
  );
  if (driver) return `@effect/sql-pg/${driver[1]}.js:${driver[2]}:${driver[3]}`;
  const schema = frame.match(
    /effect\/(?:dist|src)\/(?:sql\/)?(SqlSchema|SqlError|Schema)\.[cm]?[jt]s:(\d+):(\d+)/,
  );
  if (schema) return `effect/${schema[1]}.js:${schema[2]}:${schema[3]}`;
  const pool = frame.match(/pg-pool\/(index\.js:\d+:\d+)/);
  if (pool) return `pg-pool/${pool[1]}`;
  const runtime = frame.match(/(node:(?:net|dns|tls|events):\d+:\d+)/);
  if (runtime) return runtime[1];
  return undefined;
}

function failureLocation(stack: unknown) {
  if (typeof stack !== "string") return undefined;
  for (const frame of stack.slice(0, 16_384).split("\n").slice(1, 17)) {
    if (!/^\s+at\s/.test(frame)) continue;
    const location = frameLocation(frame);
    if (location) return location;
  }
  return undefined;
}

const CODE_CATEGORIES = new Map<string, readonly [string, string]>([
  ["53300", ["database.connection_capacity", "database.connection_capacity"]],
  ["53400", ["database.connection_capacity", "database.connection_capacity"]],
  ["ETIMEDOUT", ["database.connection_timeout", "network.timeout"]],
  [
    "ECONNREFUSED",
    ["database.connection_refused", "network.connection_refused"],
  ],
  ["ECONNRESET", ["database.connection_lost", "network.connection_lost"]],
  ["EPIPE", ["database.connection_lost", "network.connection_lost"]],
  ["ENOTFOUND", ["database.name_resolution", "network.name_resolution"]],
  ["EAI_AGAIN", ["database.name_resolution", "network.name_resolution"]],
]);
const CLASS_CATEGORIES = new Map([
  ["ConnectionError", "database.connection"],
  ["AuthenticationError", "database.authentication"],
  ["AuthorizationError", "database.authorization"],
  ["SqlSyntaxError", "database.syntax"],
  ["StatementTimeoutError", "database.statement_timeout"],
  ["LockTimeoutError", "database.statement_timeout"],
]);
const TIMEOUT_CATEGORIES = new Map([
  ["timeout exceeded when trying to connect", "database.pool_timeout"],
  ["Connection timed out", "database.connection_timeout"],
]);

function failureCategory(
  value: Record<string, unknown>,
  errorClass: string,
  database: boolean,
) {
  if (errorClass === "SchemaError")
    return database ? "database.decode" : "schema.decode";
  if (errorClass === "PgTypesCodecError") return "database.decode";
  const coded = CODE_CATEGORIES.get(value.code as string);
  if (coded) return coded[database ? 0 : 1];
  if (database && errorClass === "Error") {
    const timeout = TIMEOUT_CATEGORIES.get(value.message as string);
    if (timeout) return timeout;
  }
  const category = CLASS_CATEGORIES.get(errorClass);
  if (category) return category;
  if (database) return "database.failure";
  if (errorClass.startsWith("Socket")) return "socket.failure";
  return "unexpected.failure";
}

function failureClass(value: Record<string, unknown>) {
  const name = typeof value._tag === "string" ? value._tag : value.name;
  return typeof name === "string" && ERROR_CLASSES.has(name)
    ? name
    : "UnknownFailure";
}

function failureCode(code: unknown) {
  if (typeof code !== "string") return undefined;
  return /^[0-9]{2}[0-9A-Z]{3}$/.test(code) || NETWORK_CODES.has(code)
    ? code
    : undefined;
}

// SQL and schema errors can include bound credentials or the rejected payload.
// Keep the nested failure classification and origin, never the message or data.
function failureDetails(failure: unknown) {
  const chain: Array<{
    errorClass: string;
    category: string;
    code?: string;
    operation?: string;
    location?: string;
  }> = [];
  const seen = new Set<object>();
  let current = failure;
  let database = false;
  for (let depth = 0; depth < 4; depth++) {
    if (!current || typeof current !== "object" || seen.has(current)) break;
    seen.add(current);
    const value = current as Record<string, unknown>;
    const errorClass = failureClass(value);
    database ||= errorClass === "SqlError";
    const code = failureCode(value.code);
    const location = failureLocation(value.stack);
    const operation =
      typeof value.operation === "string" && OPERATIONS.has(value.operation)
        ? value.operation
        : undefined;
    chain.push({
      errorClass,
      category: failureCategory(value, errorClass, database),
      ...(code ? { code } : {}),
      ...(operation ? { operation } : {}),
      ...(location ? { location } : {}),
    });
    current = value.cause;
  }
  return chain.length > 0
    ? chain
    : [{ errorClass: "UnknownFailure", category: "unexpected.failure" }];
}

export const logFailureCause = Effect.fnUntraced(function* (
  message: string,
  cause: Cause.Cause<unknown>,
  severity: "Error" | "Warn" = "Warn",
) {
  const reasons = cause.reasons.slice(0, 8).map((reason) => {
    if (Cause.isInterruptReason(reason))
      return Cause.makeInterruptReason(reason.fiberId);
    const value = Cause.isFailReason(reason) ? reason.error : reason.defect;
    const safe = failureDetails(value);
    return Cause.isFailReason(reason)
      ? Cause.makeFailReason(safe)
      : Cause.makeDieReason(safe);
  });
  yield* (severity === "Error" ? Effect.logError : Effect.logWarning)(
    message,
    Cause.fromReasons(reasons),
  );
});
