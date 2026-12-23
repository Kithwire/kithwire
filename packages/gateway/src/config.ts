import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_STREAM_IDLE_MS } from "@kithwire/chat-core";
import {
  ConfigProvider,
  Config as EnvConfig,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import {
  compileSigningKeys,
  SigningKeys,
  type SigningKeyObjects,
} from "./auth/keys";
import { OPERATOR_EMAIL } from "./auth/identifiers";
import {
  type AddressRange,
  parseAddressRanges,
} from "./auth/operators/client-address";
import { decodeSecretJson } from "./auth/secret-json";
import { optionalSecretProblem, secretProblem } from "./auth/secret-rules";
import { parseSwitch, SWITCH_PROBLEM } from "./console-rules";

export interface Config {
  port: number;
  authorizationSnapshots: "on" | "off";
  authorizationSnapshotChannels: number;
  authorizationSnapshotMembers: number;
  httpListenBacklog: number;
  wsMaxSetupsPerSecond: number;
  dbPoolMax: number;
  dbReadPoolMax: number;
  wsMaxConnectionsPerUser: number;
  // Connections this process sets up at once (ws/connection-admission.ts);
  // past it an upgrade request answers 503.
  wsMaxConcurrentSetups: number;
  wsHeartbeatMs: number;
  wsStreamExpiryMs: number;
  wsAllowQueryToken: boolean;
  wsMaxPayloadBytes: number;
  rateLimitMessagesPerUserPerMin: number;
  rateLimitMessagesPerChannelPerMin: number;
  rateLimitStreamFramesPerUserPerSec: number;
  rateLimitSyncChannelsPerUserPerMin: number;
  rateLimitSearchesPerUserPerMin: number;
  rateLimitUploadsPerUserPerMin: number;
  // The most a user may hold in upload reservations that are neither
  // attached to a message nor expired (rest/server/uploads-handlers.ts).
  uploadPendingMaxPerUser: number;
  uploadPendingMaxBytesPerUser: number;
  // Most active members a channel may have (rest/server/channel-members.ts).
  channelMaxMembers: number;
  // Pinned Postgres connections the listener spreads its LISTENs over.
  listenerConnections: number;
  listenerProbeIntervalMs: number;
  listenerProbeTimeoutMs: number;
  listenerProbeHardTimeoutMs: number;
  // Webhooks. Destinations on loopback and private addresses are
  // refused unless the deployment allows them; link-local ones always are.
  webhookAllowPrivateNetworks: boolean;
  // Production, unless private networks are allowed.
  webhookRequireHttps: boolean;
  // Attempts a delivery gets before it is dead-lettered.
  webhookMaxAttempts: number;
  webhookTimeoutMs: number;
  // Requests this gateway has in flight at once.
  webhookConcurrency: number;
  // How long a delivery's row is kept, whatever became of it.
  webhookRetentionDays: number;
  // Google's endpoints for access tokens and pushes (push/fcm-client.ts). Not
  // an environment variable: only tests point them elsewhere.
  pushEndpoints: { readonly tokenUrl: string; readonly fcmUrl: string };
  // Notifications a listener consumer may fall behind by before the oldest
  // unconsumed ones are kept and newer ones dropped (and their recipients told
  // to resync).
  listenerBacklog: number;
  databaseUrl: Redacted.Redacted<string>;
  signingKeys: Redacted.Redacted<SigningKeyObjects>;
  // Where the gateway itself reaches storage (S3_ENDPOINT).
  s3Endpoint: string;
  // Where clients reach storage (S3_PUBLIC_ENDPOINT, else S3_ENDPOINT):
  // upload and download URLs are signed for this origin.
  s3PublicEndpoint: string;
  s3AccessKey: Redacted.Redacted<string>;
  s3SecretKey: Redacted.Redacted<string>;
  s3Bucket: string;
  corsOrigins: string[] | true;
  // When set, GET /metrics requires it as a bearer token
  // (METRICS_BEARER_TOKEN); unset, /metrics is open and the deployment
  // restricts it.
  metricsBearerToken: Redacted.Redacted<string> | undefined;
  // The Console's Operators.
  console: ConsoleConfig;
}

// With the Console off there is no /api/auth and no Operator pool, and the
// Admin API accepts API keys only.
export type ConsoleConfig =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      // Better Auth's secret (CONSOLE_AUTH_SECRET; auth/secret-rules.ts).
      readonly authSecret: Redacted.Redacted<string>;
      // Becomes the Deployment owner when none exists (KITHWIRE_OWNER_EMAIL).
      readonly ownerEmail: string | undefined;
      // The deployment's public origin (CONSOLE_PUBLIC_URL): Better Auth's
      // base URL and the origin of set-password links.
      readonly publicUrl: string | undefined;
      // Origins whose credentialed requests the Console may make: the public
      // URL's, CONSOLE_TRUSTED_ORIGINS and, outside production,
      // http://localhost:3200 (`pnpm console:dev`).
      readonly trustedOrigins: ReadonlyArray<string>;
      // The Console's static export, served at /console (CONSOLE_DIR).
      readonly directory: string;
      // Proxies whose X-Forwarded-For is believed (CONSOLE_TRUSTED_PROXIES):
      // Operator sign-in is rate-limited by the client address derived from
      // the TCP peer and, past these, that header. Empty trusts no header.
      readonly trustedProxies: ReadonlyArray<AddressRange>;
      // Better Auth's rate limits: on in every deployment; only test
      // harnesses turn them off.
      readonly rateLimit: boolean;
    };

export class GatewayConfig extends Context.Service<GatewayConfig, Config>()(
  "@kithwire/gateway/config/GatewayConfig",
) {
  static readonly layer = (config: Config) =>
    Layer.succeed(GatewayConfig, config);
}

export const CONFIG_DEFAULTS: Pick<
  Config,
  | "authorizationSnapshots"
  | "authorizationSnapshotChannels"
  | "authorizationSnapshotMembers"
  | "httpListenBacklog"
  | "wsMaxSetupsPerSecond"
  | "dbPoolMax"
  | "dbReadPoolMax"
  | "wsMaxConnectionsPerUser"
  | "wsMaxConcurrentSetups"
  | "wsHeartbeatMs"
  | "wsStreamExpiryMs"
  | "wsAllowQueryToken"
  | "wsMaxPayloadBytes"
  | "rateLimitMessagesPerUserPerMin"
  | "rateLimitMessagesPerChannelPerMin"
  | "rateLimitStreamFramesPerUserPerSec"
  | "rateLimitSyncChannelsPerUserPerMin"
  | "rateLimitSearchesPerUserPerMin"
  | "rateLimitUploadsPerUserPerMin"
  | "uploadPendingMaxPerUser"
  | "uploadPendingMaxBytesPerUser"
  | "channelMaxMembers"
  | "listenerProbeIntervalMs"
  | "listenerProbeTimeoutMs"
  | "listenerProbeHardTimeoutMs"
  | "listenerConnections"
  | "listenerBacklog"
  | "webhookAllowPrivateNetworks"
  | "webhookMaxAttempts"
  | "webhookTimeoutMs"
  | "webhookConcurrency"
  | "webhookRetentionDays"
  | "pushEndpoints"
> = {
  authorizationSnapshots: "on",
  authorizationSnapshotChannels: 30_000,
  authorizationSnapshotMembers: 500_000,
  httpListenBacklog: 4096,
  wsMaxSetupsPerSecond: 200,
  dbPoolMax: 6,
  dbReadPoolMax: 4,
  wsMaxConnectionsPerUser: 5,
  wsMaxConcurrentSetups: 256,
  wsHeartbeatMs: 30_000,
  wsStreamExpiryMs: DEFAULT_STREAM_IDLE_MS,
  wsAllowQueryToken: false,
  wsMaxPayloadBytes: 64 * 1024,
  rateLimitMessagesPerUserPerMin: 30,
  rateLimitMessagesPerChannelPerMin: 60,
  rateLimitStreamFramesPerUserPerSec: 10,
  // Counted per channel a sync.request names: ten reconnects of a user in 100
  // channels a minute, or a thousand history pages.
  rateLimitSyncChannelsPerUserPerMin: 1000,
  // A search may hold a pooled connection for its whole statement timeout
  // (db/messages.ts, 2 s): 30 a minute keeps one user's steady searching to
  // at most one connection, and a search box searching every 2 s passes.
  rateLimitSearchesPerUserPerMin: 30,
  // Presigned uploads: each writes a reservation, so the bucket bounds a
  // user's writes as well as the storage it can ask for.
  rateLimitUploadsPerUserPerMin: 30,
  // A reservation lasts an hour unless a message consumes it. Twenty at once
  // covers a burst of picked photos; 256 MiB holds two videos of the largest
  // size (validation/upload-policy.ts) and is the most one user can have
  // waiting in storage for a message.
  uploadPendingMaxPerUser: 20,
  uploadPendingMaxBytesPerUser: 256 * 1024 * 1024,
  channelMaxMembers: 100,
  listenerConnections: 4,
  listenerProbeIntervalMs: 30_000,
  listenerProbeTimeoutMs: 2000,
  listenerProbeHardTimeoutMs: 20_000,
  // A NOTIFY payload is at most 8 KB and usually well under 1 KB.
  listenerBacklog: 10_000,
  webhookAllowPrivateNetworks: false,
  // With the backoff in webhooks/delivery.ts, three to six hours of retries.
  webhookMaxAttempts: 12,
  webhookTimeoutMs: 10_000,
  webhookConcurrency: 16,
  webhookRetentionDays: 7,
  pushEndpoints: {
    tokenUrl: "https://oauth2.googleapis.com/token",
    fcmUrl: "https://fcm.googleapis.com",
  },
};

const DEVELOPMENT_S3_CREDENTIAL = "rustfsadmin";
// Where `pnpm console:dev` serves the Console.
export const DEVELOPMENT_CONSOLE_ORIGIN = "http://localhost:3200";
// The Console export beside the gateway package: this module is
// packages/gateway/src/config.ts in development and tests, and is bundled into
// packages/gateway/dist/index.js, so one level up is the gateway package
// either way. In the workspace that is packages/console/out; the image keeps
// the gateway package at /app and copies the export to /console/out.
export const DEFAULT_CONSOLE_DIR = fileURLToPath(
  new URL("../../console/out", import.meta.url),
);
const DEVELOPMENT_CORS_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const Port = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 }));

const positiveInt = (name: string, fallback: number) =>
  EnvConfig.schema(PositiveInt, name).pipe(EnvConfig.withDefault(fallback));

// Only the exact string "true" enables a flag; any other value leaves it off.
const flag = (name: string, fallback: boolean) =>
  EnvConfig.String(name).pipe(
    EnvConfig.map((value) => value === "true"),
    EnvConfig.withDefault(fallback),
  );

const s3Credential = (name: string, production: boolean) =>
  production
    ? EnvConfig.Redacted(name)
    : EnvConfig.Redacted(name).pipe(
        EnvConfig.withDefault(Redacted.make(DEVELOPMENT_S3_CREDENTIAL)),
      );

// "*" → allow all origins (reflects request origin). Comma-separated list
// → explicit allowlist. Unset → in dev, default to localhost origins so
// the bundled examples/web sample works out of the box; in production
// default to an empty allowlist so a forgotten env var fails closed
// instead of silently exposing a permissive-looking dev default.
const corsOrigins = (production: boolean) =>
  Effect.gen(function* () {
    const value = yield* EnvConfig.option(EnvConfig.String("CORS_ORIGINS"));
    if (Option.isNone(value)) {
      if (!production) return DEVELOPMENT_CORS_ORIGINS;
      yield* Effect.logWarning(
        "[config] CORS_ORIGINS is not set in production — all cross-origin requests will be rejected",
      );
      return [];
    }
    if (value.value === "*") return true as const;
    return value.value
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
  });

const invalid = (name: string, problem: string) =>
  EnvConfig.fail(
    new ConfigProvider.SourceError({ message: `${name} ${problem}` }),
  );

const signingKeys = EnvConfig.option(
  EnvConfig.Redacted("SESSION_SIGNING_KEYS"),
).pipe(
  EnvConfig.flatMap((value) =>
    // Unset, or the empty value of a copied .env.example.
    Option.isNone(value) || Redacted.value(value.value).trim() === ""
      ? invalid(
          "SESSION_SIGNING_KEYS",
          'is required: a JSON document such as {"active":"k1","keys":{"k1":"<secret>"}}, each secret from `openssl rand -hex 32` (`node scripts/dev-credentials.mjs` writes one for development)',
        )
      : Result.match(
          decodeSecretJson(SigningKeys, Redacted.value(value.value)),
          {
            onFailure: (problem) => invalid("SESSION_SIGNING_KEYS", problem),
            onSuccess: (keys) =>
              EnvConfig.succeed(Redacted.make(compileSigningKeys(keys))),
          },
        ),
  ),
);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// An S3 endpoint as the AWS SDK takes it: an http(s) URL without
// credentials, query or fragment.
const storageEndpoint = (name: string, value: string) => {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  const usable =
    url !== undefined &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "";
  return usable
    ? EnvConfig.succeed(value)
    : invalid(
        name,
        "must be an http(s) URL without credentials, query or fragment",
      );
};

// Presigned URLs are opened by clients, not by the gateway: the origin they
// are signed for is S3_PUBLIC_ENDPOINT, or S3_ENDPOINT when clients reach
// storage at the same address the gateway does.
const storageEndpoints = (production: boolean) =>
  Effect.gen(function* () {
    const s3Endpoint = yield* storageEndpoint(
      "S3_ENDPOINT",
      yield* EnvConfig.String("S3_ENDPOINT").pipe(
        EnvConfig.withDefault("http://localhost:9000"),
      ),
    );
    const explicit = yield* EnvConfig.String("S3_PUBLIC_ENDPOINT").pipe(
      EnvConfig.withDefault(""),
    );
    const s3PublicEndpoint =
      explicit.trim() === ""
        ? s3Endpoint
        : yield* storageEndpoint("S3_PUBLIC_ENDPOINT", explicit.trim());
    if (production && LOOPBACK_HOSTS.has(new URL(s3PublicEndpoint).hostname))
      yield* Effect.logWarning(
        "[config] upload and download URLs are signed for a loopback address, which only clients on this machine can open: set S3_PUBLIC_ENDPOINT to the origin clients reach storage at",
      );
    return { s3Endpoint, s3PublicEndpoint };
  });

// Optional; a token that is set follows the secret rules.
const metricsBearerToken = EnvConfig.option(
  EnvConfig.Redacted("METRICS_BEARER_TOKEN"),
).pipe(
  EnvConfig.flatMap((token) => {
    const text = Option.isSome(token) ? Redacted.value(token.value) : "";
    const problem = optionalSecretProblem(text);
    if (problem !== undefined) return invalid("METRICS_BEARER_TOKEN", problem);
    return EnvConfig.succeed(
      Option.isSome(token) && text !== "" ? token.value : undefined,
    );
  }),
);

// An http(s) origin, or undefined for anything else.
const originOf = (value: string): string | undefined => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
};

const consoleAuthSecret = EnvConfig.option(
  EnvConfig.Redacted("CONSOLE_AUTH_SECRET"),
).pipe(
  EnvConfig.flatMap((secret) => {
    // Compose and a copied .env.example pass the variable empty.
    if (Option.isNone(secret) || Redacted.value(secret.value) === "")
      return invalid(
        "CONSOLE_AUTH_SECRET",
        "is required while the Console is enabled (set CONSOLE_ENABLED=false to turn it off)",
      );
    const problem = secretProblem(Redacted.value(secret.value));
    return problem === undefined
      ? EnvConfig.succeed(secret.value)
      : invalid("CONSOLE_AUTH_SECRET", problem);
  }),
);

const ownerEmail = EnvConfig.option(
  EnvConfig.String("KITHWIRE_OWNER_EMAIL"),
).pipe(
  EnvConfig.flatMap((email) =>
    Option.isNone(email) || email.value.trim() === ""
      ? EnvConfig.succeed(undefined)
      : OPERATOR_EMAIL.test(email.value.trim())
        ? EnvConfig.succeed(email.value.trim().toLowerCase())
        : invalid("KITHWIRE_OWNER_EMAIL", "must be an email address"),
  ),
);

const publicUrl = EnvConfig.option(EnvConfig.String("CONSOLE_PUBLIC_URL")).pipe(
  EnvConfig.flatMap((url) => {
    if (Option.isNone(url) || url.value.trim() === "")
      return EnvConfig.succeed(undefined);
    const origin = originOf(url.value.trim());
    return origin === undefined
      ? invalid("CONSOLE_PUBLIC_URL", "must be an http(s) URL")
      : EnvConfig.succeed(origin);
  }),
);

const trustedOrigins = EnvConfig.String("CONSOLE_TRUSTED_ORIGINS").pipe(
  EnvConfig.withDefault(""),
  EnvConfig.flatMap((value) => {
    const listed = value
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
    const origins = listed
      .map(originOf)
      .filter((origin): origin is string => origin !== undefined);
    return origins.length === listed.length
      ? EnvConfig.succeed(origins)
      : invalid(
          "CONSOLE_TRUSTED_ORIGINS",
          "must be a comma-separated list of http(s) origins",
        );
  }),
);

const trustedProxies = EnvConfig.String("CONSOLE_TRUSTED_PROXIES").pipe(
  EnvConfig.withDefault(""),
  EnvConfig.flatMap((value) => {
    const ranges = parseAddressRanges(value);
    return ranges === undefined
      ? invalid(
          "CONSOLE_TRUSTED_PROXIES",
          "must be a comma-separated list of IP addresses or CIDR ranges",
        )
      : EnvConfig.succeed(ranges);
  }),
);

// An absolute directory, or one relative to the working directory.
const consoleDir = EnvConfig.String("CONSOLE_DIR").pipe(
  EnvConfig.withDefault(""),
  EnvConfig.map((value) => {
    const directory = value.trim();
    if (directory === "") return DEFAULT_CONSOLE_DIR;
    return isAbsolute(directory) ? directory : resolve(directory);
  }),
);

// A switch (console-rules.ts); unset or blank is `fallback`, anything it does
// not accept fails startup.
const onOff = (name: string, fallback: boolean) =>
  EnvConfig.String(name).pipe(
    EnvConfig.withDefault(""),
    EnvConfig.flatMap((value) => {
      const parsed = parseSwitch(value, fallback);
      return parsed === undefined
        ? invalid(name, SWITCH_PROBLEM)
        : EnvConfig.succeed(parsed);
    }),
  );

// The Console is on unless CONSOLE_ENABLED turns it off; it then needs its
// secret.
const consoleSettings = (production: boolean) =>
  Effect.gen(function* () {
    const enabled = yield* onOff("CONSOLE_ENABLED", true);
    if (!enabled) return { enabled: false } as const satisfies ConsoleConfig;
    const url = yield* publicUrl;
    const origins = [
      ...(url === undefined ? [] : [url]),
      ...(yield* trustedOrigins),
      ...(production ? [] : [DEVELOPMENT_CONSOLE_ORIGIN]),
    ];
    return {
      enabled: true,
      authSecret: yield* consoleAuthSecret,
      ownerEmail: yield* ownerEmail,
      publicUrl: url,
      trustedOrigins: [...new Set(origins)],
      directory: yield* consoleDir,
      trustedProxies: yield* trustedProxies,
      rateLimit: true,
    } as const satisfies ConsoleConfig;
  });

// The pool, socket, rate and channel limits, each a positive integer.
const limitSettings = EnvConfig.all({
  httpListenBacklog: positiveInt(
    "HTTP_LISTEN_BACKLOG",
    CONFIG_DEFAULTS.httpListenBacklog,
  ),
  wsMaxSetupsPerSecond: positiveInt(
    "WS_MAX_SETUPS_PER_SECOND",
    CONFIG_DEFAULTS.wsMaxSetupsPerSecond,
  ),
  dbPoolMax: positiveInt("DB_POOL_MAX", CONFIG_DEFAULTS.dbPoolMax),
  dbReadPoolMax: positiveInt("DB_READ_POOL_MAX", CONFIG_DEFAULTS.dbReadPoolMax),
  wsMaxConnectionsPerUser: positiveInt(
    "WS_MAX_CONNECTIONS_PER_USER",
    CONFIG_DEFAULTS.wsMaxConnectionsPerUser,
  ),
  wsMaxConcurrentSetups: positiveInt(
    "WS_MAX_CONCURRENT_SETUPS",
    CONFIG_DEFAULTS.wsMaxConcurrentSetups,
  ),
  wsHeartbeatMs: positiveInt("WS_HEARTBEAT_MS", CONFIG_DEFAULTS.wsHeartbeatMs),
  wsStreamExpiryMs: positiveInt(
    "WS_STREAM_EXPIRY_MS",
    CONFIG_DEFAULTS.wsStreamExpiryMs,
  ),
  wsMaxPayloadBytes: positiveInt(
    "WS_MAX_PAYLOAD_BYTES",
    CONFIG_DEFAULTS.wsMaxPayloadBytes,
  ),
  rateLimitMessagesPerUserPerMin: positiveInt(
    "RATE_LIMIT_MESSAGES_PER_USER_PER_MIN",
    CONFIG_DEFAULTS.rateLimitMessagesPerUserPerMin,
  ),
  rateLimitMessagesPerChannelPerMin: positiveInt(
    "RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN",
    CONFIG_DEFAULTS.rateLimitMessagesPerChannelPerMin,
  ),
  rateLimitStreamFramesPerUserPerSec: positiveInt(
    "RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC",
    CONFIG_DEFAULTS.rateLimitStreamFramesPerUserPerSec,
  ),
  rateLimitSyncChannelsPerUserPerMin: positiveInt(
    "RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN",
    CONFIG_DEFAULTS.rateLimitSyncChannelsPerUserPerMin,
  ),
  rateLimitSearchesPerUserPerMin: positiveInt(
    "RATE_LIMIT_SEARCHES_PER_USER_PER_MIN",
    CONFIG_DEFAULTS.rateLimitSearchesPerUserPerMin,
  ),
  rateLimitUploadsPerUserPerMin: positiveInt(
    "RATE_LIMIT_UPLOADS_PER_USER_PER_MIN",
    CONFIG_DEFAULTS.rateLimitUploadsPerUserPerMin,
  ),
  uploadPendingMaxPerUser: positiveInt(
    "UPLOAD_PENDING_MAX_PER_USER",
    CONFIG_DEFAULTS.uploadPendingMaxPerUser,
  ),
  uploadPendingMaxBytesPerUser: positiveInt(
    "UPLOAD_PENDING_MAX_BYTES_PER_USER",
    CONFIG_DEFAULTS.uploadPendingMaxBytesPerUser,
  ),
  channelMaxMembers: positiveInt(
    "CHANNEL_MAX_MEMBERS",
    CONFIG_DEFAULTS.channelMaxMembers,
  ),
});

const listenerSettings = EnvConfig.all({
  listenerProbeIntervalMs: positiveInt(
    "LISTENER_PROBE_INTERVAL_MS",
    CONFIG_DEFAULTS.listenerProbeIntervalMs,
  ),
  listenerProbeTimeoutMs: positiveInt(
    "LISTENER_PROBE_TIMEOUT_MS",
    CONFIG_DEFAULTS.listenerProbeTimeoutMs,
  ),
  listenerProbeHardTimeoutMs: positiveInt(
    "LISTENER_PROBE_HARD_TIMEOUT_MS",
    CONFIG_DEFAULTS.listenerProbeHardTimeoutMs,
  ),
  listenerConnections: positiveInt(
    "LISTENER_CONNECTIONS",
    CONFIG_DEFAULTS.listenerConnections,
  ).pipe(
    EnvConfig.flatMap((count) =>
      count <= 256
        ? EnvConfig.succeed(count)
        : invalid(
            "LISTENER_CONNECTIONS",
            "must be at most 256 (one lane per message shard)",
          ),
    ),
  ),
  listenerBacklog: positiveInt(
    "LISTENER_BACKLOG",
    CONFIG_DEFAULTS.listenerBacklog,
  ),
}).pipe(
  EnvConfig.flatMap((settings) =>
    settings.listenerProbeHardTimeoutMs < settings.listenerProbeTimeoutMs
      ? invalid(
          "LISTENER_PROBE_HARD_TIMEOUT_MS",
          "must be at least LISTENER_PROBE_TIMEOUT_MS",
        )
      : EnvConfig.succeed(settings),
  ),
);

// Plain http is for development and for receivers inside the deployment's own
// network: production requires https unless private networks are allowed.
const webhookSettings = (production: boolean) =>
  EnvConfig.all({
    webhookAllowPrivateNetworks: onOff(
      "WEBHOOK_ALLOW_PRIVATE_NETWORKS",
      CONFIG_DEFAULTS.webhookAllowPrivateNetworks,
    ),
    webhookMaxAttempts: positiveInt(
      "WEBHOOK_MAX_ATTEMPTS",
      CONFIG_DEFAULTS.webhookMaxAttempts,
    ),
    webhookTimeoutMs: positiveInt(
      "WEBHOOK_TIMEOUT_MS",
      CONFIG_DEFAULTS.webhookTimeoutMs,
    ),
    webhookConcurrency: positiveInt(
      "WEBHOOK_CONCURRENCY",
      CONFIG_DEFAULTS.webhookConcurrency,
    ),
    webhookRetentionDays: positiveInt(
      "WEBHOOK_RETENTION_DAYS",
      CONFIG_DEFAULTS.webhookRetentionDays,
    ),
  }).pipe(
    EnvConfig.map((settings) => ({
      ...settings,
      webhookRequireHttps: production && !settings.webhookAllowPrivateNetworks,
    })),
  );

export const isProduction = EnvConfig.String("NODE_ENV").pipe(
  EnvConfig.map((value) => value === "production"),
  EnvConfig.withDefault(false),
);

export const loadConfig: Effect.Effect<Config, EnvConfig.ConfigError> =
  Effect.gen(function* () {
    const production = yield* isProduction;
    const settings = yield* EnvConfig.all({
      authorizationSnapshotMembers: positiveInt(
        "AUTHORIZATION_SNAPSHOT_MEMBERS",
        CONFIG_DEFAULTS.authorizationSnapshotMembers,
      ),
      authorizationSnapshotChannels: positiveInt(
        "AUTHORIZATION_SNAPSHOT_CHANNELS",
        CONFIG_DEFAULTS.authorizationSnapshotChannels,
      ),
      authorizationSnapshots: EnvConfig.schema(
        Schema.Literals(["on", "off"]),
        "AUTHORIZATION_SNAPSHOTS",
      ).pipe(EnvConfig.withDefault(CONFIG_DEFAULTS.authorizationSnapshots)),
      port: EnvConfig.schema(Port, "PORT").pipe(EnvConfig.withDefault(3100)),
      wsAllowQueryToken: flag(
        "WS_ALLOW_QUERY_TOKEN",
        CONFIG_DEFAULTS.wsAllowQueryToken,
      ),
      databaseUrl: EnvConfig.Redacted("DATABASE_URL"),
      signingKeys,
      metricsBearerToken,
      s3AccessKey: s3Credential("S3_ACCESS_KEY", production),
      s3SecretKey: s3Credential("S3_SECRET_KEY", production),
      s3Bucket: EnvConfig.String("S3_BUCKET").pipe(
        EnvConfig.withDefault("kithwire-uploads"),
      ),
    });
    return {
      ...settings,
      ...(yield* storageEndpoints(production)),
      ...(yield* limitSettings),
      ...(yield* listenerSettings),
      ...(yield* webhookSettings(production)),
      pushEndpoints: CONFIG_DEFAULTS.pushEndpoints,
      corsOrigins: yield* corsOrigins(production),
      console: yield* consoleSettings(production),
    };
  });
