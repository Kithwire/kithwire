import { assert, describe, it } from "@effect/vitest";
import { KeyObject, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigProvider, Effect, Redacted } from "effect";
import { loadConfig } from "../src/config";

const { rustfsConfig } = createRequire(import.meta.url)(
  "../../../scripts/rustfs-config.mjs",
);

// Secrets the rules accept, made for this run.
const generatedSecret = () => randomBytes(32).toString("hex");
const SIGNING_KEY = generatedSecret();
const CONSOLE_SECRET = generatedSecret();
// What .env.example shipped in both secret fields until it shipped them empty.
const OLD_PLACEHOLDER = "<generate-with-openssl-rand-hex-32>";
const signingKeys = (key: string) =>
  JSON.stringify({ active: "x", keys: { x: key } });

const developmentEnv = {
  DATABASE_URL: "postgres://localhost/test",
  SESSION_SIGNING_KEYS: signingKeys(SIGNING_KEY),
  CORS_ORIGINS: "https://example.com",
  CONSOLE_AUTH_SECRET: CONSOLE_SECRET,
};

const productionEnv = {
  ...developmentEnv,
  NODE_ENV: "production",
  S3_ACCESS_KEY: "production-access",
  S3_SECRET_KEY: "production-secret",
};

const loadFrom = (env: Record<string, string>) =>
  loadConfig.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );

const messageOfFailure = (env: Record<string, string>) =>
  loadFrom(env).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

const without = (
  env: Record<string, string>,
  name: string,
): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([key]) => key !== name));

describe("production configuration", () => {
  it.effect.each(["S3_ACCESS_KEY", "S3_SECRET_KEY"])("requires %s", (missing) =>
    Effect.gen(function* () {
      const message = yield* messageOfFailure(without(productionEnv, missing));
      assert.include(message, missing);
    }),
  );
  it.effect.each(["S3_ACCESS_KEY", "S3_SECRET_KEY"])(
    "rejects empty %s",
    (empty) =>
      Effect.gen(function* () {
        const message = yield* messageOfFailure({
          ...productionEnv,
          [empty]: "",
        });
        assert.include(message, empty);
      }),
  );
  it.effect("rejects a short signing key, naming it without its text", () =>
    Effect.gen(function* () {
      const message = yield* messageOfFailure({
        ...productionEnv,
        SESSION_SIGNING_KEYS: JSON.stringify({
          active: "x",
          keys: { x: "SECRET".repeat(5) },
        }),
      });
      assert.include(
        message,
        "SESSION_SIGNING_KEYS keys.x must be at least 32 bytes",
      );
      assert.notInclude(message, "SECRET");
    }),
  );
  it.effect(
    "refuses a signing key or Console secret copied from a published template",
    () =>
      Effect.gen(function* () {
        const key = yield* messageOfFailure({
          ...productionEnv,
          SESSION_SIGNING_KEYS: signingKeys(OLD_PLACEHOLDER),
        });
        assert.include(
          key,
          "SESSION_SIGNING_KEYS keys.x is a placeholder published in the Kithwire repository",
        );
        const secret = yield* messageOfFailure({
          ...productionEnv,
          CONSOLE_AUTH_SECRET: OLD_PLACEHOLDER.toUpperCase(),
        });
        assert.include(
          secret,
          "CONSOLE_AUTH_SECRET is a placeholder published in the Kithwire repository",
        );
        for (const message of [key, secret])
          assert.notInclude(message.toLowerCase(), OLD_PLACEHOLDER);
      }),
  );
  it.effect("refuses a secret that is one character or a short pattern", () =>
    Effect.gen(function* () {
      for (const weak of ["x".repeat(64), "abc123".repeat(8)]) {
        const key = yield* messageOfFailure({
          ...productionEnv,
          SESSION_SIGNING_KEYS: signingKeys(weak),
        });
        assert.include(
          key,
          "SESSION_SIGNING_KEYS keys.x must contain at least 8 different characters",
        );
        const secret = yield* messageOfFailure({
          ...productionEnv,
          CONSOLE_AUTH_SECRET: weak,
        });
        assert.include(
          secret,
          "CONSOLE_AUTH_SECRET must contain at least 8 different characters",
        );
        assert.notInclude(key + secret, weak);
      }
    }),
  );
  it.effect("refuses the empty secrets of a copied .env.example", () =>
    Effect.gen(function* () {
      const keys = yield* messageOfFailure({
        ...productionEnv,
        SESSION_SIGNING_KEYS: "",
      });
      assert.include(keys, "SESSION_SIGNING_KEYS is required");
      const secret = yield* messageOfFailure({
        ...productionEnv,
        CONSOLE_AUTH_SECRET: "",
      });
      assert.include(secret, "CONSOLE_AUTH_SECRET is required");
    }),
  );
  it.effect("accepts explicit credentials and a 32-byte signing key", () =>
    Effect.gen(function* () {
      const config = yield* loadFrom(productionEnv);
      assert.isTrue(
        Redacted.value(config.signingKeys).keys["x"] instanceof KeyObject,
      );
      assert.strictEqual(
        Redacted.value(config.s3AccessKey),
        "production-access",
      );
      assert.strictEqual(
        Redacted.value(config.s3SecretKey),
        "production-secret",
      );
    }),
  );
  it.effect("preserves development defaults and explicit signing keys", () =>
    Effect.gen(function* () {
      const config = yield* loadFrom({
        ...developmentEnv,
        NODE_ENV: "development",
      });
      assert.isTrue(
        Redacted.value(config.signingKeys).keys["x"] instanceof KeyObject,
      );
      assert.strictEqual(Redacted.value(config.s3AccessKey), "rustfsadmin");
      assert.strictEqual(Redacted.value(config.s3SecretKey), "rustfsadmin");
    }),
  );
});

describe("required settings", () => {
  it.effect.each(["DATABASE_URL", "SESSION_SIGNING_KEYS"])(
    "requires %s",
    (missing) =>
      Effect.gen(function* () {
        const message = yield* messageOfFailure(
          without(developmentEnv, missing),
        );
        assert.include(message, missing);
      }),
  );
});

describe("Console configuration", () => {
  const consoleOf = (env: Record<string, string>) =>
    loadFrom(env).pipe(Effect.map((config) => config.console));

  it.effect("is enabled by default with its secret kept redacted", () =>
    Effect.gen(function* () {
      const settings = yield* consoleOf(developmentEnv);
      assert.isTrue(settings.enabled);
      if (!settings.enabled) return;
      assert.strictEqual(Redacted.value(settings.authSecret), CONSOLE_SECRET);
      assert.notInclude(String(settings.authSecret), CONSOLE_SECRET);
      assert.isUndefined(settings.ownerEmail);
      assert.isUndefined(settings.publicUrl);
    }),
  );
  it.effect(
    "rate-limits sign-in in every environment and trusts no proxy unless CONSOLE_TRUSTED_PROXIES lists it",
    () =>
      Effect.gen(function* () {
        for (const env of [developmentEnv, productionEnv]) {
          const settings = yield* consoleOf(env);
          assert.deepInclude(settings, { rateLimit: true, trustedProxies: [] });
        }
        const listed = yield* consoleOf({
          ...productionEnv,
          CONSOLE_TRUSTED_PROXIES: " 10.0.0.0/8, ,2001:db8::1 ",
        });
        assert.deepInclude(listed, {
          trustedProxies: [
            { network: Uint8Array.of(10, 0, 0, 0), prefix: 8 },
            {
              network: Uint8Array.of(32, 1, 13, 184, ...Array(11).fill(0), 1),
              prefix: 128,
            },
          ],
        });
      }),
  );
  it.effect("requires a secret of at least 32 bytes while enabled", () =>
    Effect.gen(function* () {
      const missing = yield* messageOfFailure(
        without(developmentEnv, "CONSOLE_AUTH_SECRET"),
      );
      assert.include(missing, "CONSOLE_AUTH_SECRET is required");
      const short = yield* messageOfFailure({
        ...developmentEnv,
        CONSOLE_AUTH_SECRET: "SHORTSECRET",
      });
      assert.include(short, "CONSOLE_AUTH_SECRET must be at least 32 bytes");
      assert.notInclude(short, "SHORTSECRET");
    }),
  );
  it.effect("needs no secret when disabled", () =>
    Effect.gen(function* () {
      const settings = yield* consoleOf({
        ...without(developmentEnv, "CONSOLE_AUTH_SECRET"),
        CONSOLE_ENABLED: "false",
      });
      assert.deepStrictEqual(settings, { enabled: false });
    }),
  );
  it.effect(
    "reads CONSOLE_ENABLED as true/false, 1/0, yes/no or on/off in any case, blank as enabled",
    () =>
      Effect.gen(function* () {
        for (const value of ["false", "0", "no", "off", " OFF ", "False"])
          assert.deepStrictEqual(
            yield* consoleOf({
              ...without(developmentEnv, "CONSOLE_AUTH_SECRET"),
              CONSOLE_ENABLED: value,
            }),
            { enabled: false },
            value,
          );
        for (const value of ["true", "1", "yes", "ON", " True ", "", "  "]) {
          const settings = yield* consoleOf({
            ...developmentEnv,
            CONSOLE_ENABLED: value,
          });
          assert.isTrue(settings.enabled, JSON.stringify(value));
        }
      }),
  );
  it.effect("refuses any other CONSOLE_ENABLED value at startup", () =>
    Effect.gen(function* () {
      for (const value of ["disabled", "nope", "2", "constructor"]) {
        const message = yield* messageOfFailure({
          ...developmentEnv,
          CONSOLE_ENABLED: value,
        });
        assert.include(
          message,
          "CONSOLE_ENABLED must be true or false (or 1/0, yes/no, on/off)",
        );
      }
    }),
  );
  it.effect(
    "trusts the public URL, listed origins and, outside production, the dev Console",
    () =>
      Effect.gen(function* () {
        const env = {
          CONSOLE_PUBLIC_URL: "https://kithwire.example.com/some/path",
          CONSOLE_TRUSTED_ORIGINS: " https://admin.example.com , ",
          KITHWIRE_OWNER_EMAIL: " Owner@Example.com ",
        };
        const development = yield* consoleOf({ ...developmentEnv, ...env });
        assert.deepInclude(development, {
          enabled: true,
          ownerEmail: "owner@example.com",
          publicUrl: "https://kithwire.example.com",
          trustedOrigins: [
            "https://kithwire.example.com",
            "https://admin.example.com",
            "http://localhost:3200",
          ],
        });
        const production = yield* consoleOf({ ...productionEnv, ...env });
        assert.deepInclude(production, {
          trustedOrigins: [
            "https://kithwire.example.com",
            "https://admin.example.com",
          ],
        });
      }),
  );
  it.effect(
    "serves the workspace's Console export unless CONSOLE_DIR names another",
    () =>
      Effect.gen(function* () {
        const directoryOf = (env: Record<string, string>) =>
          consoleOf({ ...developmentEnv, ...env }).pipe(
            Effect.map((settings) =>
              settings.enabled ? settings.directory : undefined,
            ),
          );
        assert.strictEqual(
          yield* directoryOf({}),
          fileURLToPath(new URL("../../console/out", import.meta.url)),
        );
        assert.strictEqual(
          yield* directoryOf({ CONSOLE_DIR: "/srv/kithwire-console" }),
          "/srv/kithwire-console",
        );
        assert.strictEqual(
          yield* directoryOf({ CONSOLE_DIR: " console-export " }),
          resolve("console-export"),
        );
      }),
  );
  it.effect.each([
    ["KITHWIRE_OWNER_EMAIL", "not-an-email"],
    ["CONSOLE_PUBLIC_URL", "ftp://kithwire.example.com"],
    ["CONSOLE_TRUSTED_ORIGINS", "https://ok.example.com,nope"],
    ["CONSOLE_TRUSTED_PROXIES", "10.0.0.0/8,proxy.internal"],
    ["CONSOLE_TRUSTED_PROXIES", "10.0.0.0/33"],
  ])("rejects %s=%s", ([name, value]) =>
    Effect.gen(function* () {
      const message = yield* messageOfFailure({
        ...developmentEnv,
        [name!]: value!,
      });
      assert.include(message, name!);
    }),
  );
});

describe("removed settings", () => {
  it.effect(
    "starts without KITHWIRE_SERVICES_FILE, which V4 removal retired",
    () =>
      Effect.gen(function* () {
        const config = yield* loadFrom({
          ...developmentEnv,
          KITHWIRE_SERVICES_FILE: "services.json",
        });
        assert.notProperty(config, "servicesFile");
      }),
  );
});

describe("storage configuration", () => {
  it.effect(
    "uses storage defaults for explicitly empty development exports",
    () =>
      Effect.gen(function* () {
        const environment = {
          ...developmentEnv,
          S3_ENDPOINT: "",
          S3_ACCESS_KEY: "",
          S3_SECRET_KEY: "",
          S3_BUCKET: "",
        };
        const config = yield* loadFrom(environment);
        const storage = rustfsConfig(environment);
        assert.strictEqual(config.s3Endpoint, storage.endpoint);
        assert.strictEqual(config.s3Bucket, storage.bucket);
        assert.strictEqual(
          Redacted.value(config.s3AccessKey),
          storage.accessKeyId,
        );
        assert.strictEqual(
          Redacted.value(config.s3SecretKey),
          storage.secretAccessKey,
        );
      }),
  );
  it.effect(
    "accepts credentials resolved from RustFS ROOT aliases in production",
    () =>
      Effect.gen(function* () {
        const storage = rustfsConfig({
          S3_ACCESS_KEY: "",
          S3_SECRET_KEY: "",
          S3_BUCKET: "",
          RUSTFS_ROOT_USER: "fixture-root",
          RUSTFS_ROOT_PASSWORD: "fixture-password",
        });
        const config = yield* loadFrom({
          ...productionEnv,
          S3_ACCESS_KEY: storage.accessKeyId,
          S3_SECRET_KEY: storage.secretAccessKey,
          S3_BUCKET: storage.bucket,
        });
        assert.strictEqual(Redacted.value(config.s3AccessKey), "fixture-root");
        assert.strictEqual(
          Redacted.value(config.s3SecretKey),
          "fixture-password",
        );
        assert.strictEqual(config.s3Bucket, storage.bucket);
      }),
  );
  it.effect(
    "signs for S3_ENDPOINT unless S3_PUBLIC_ENDPOINT names where clients reach storage",
    () =>
      Effect.gen(function* () {
        const shared = yield* loadFrom({
          ...productionEnv,
          S3_ENDPOINT: "http://rustfs:9000",
        });
        assert.strictEqual(shared.s3Endpoint, "http://rustfs:9000");
        assert.strictEqual(shared.s3PublicEndpoint, "http://rustfs:9000");
        const split = yield* loadFrom({
          ...productionEnv,
          S3_ENDPOINT: "http://rustfs:9000",
          S3_PUBLIC_ENDPOINT: " https://files.example.com ",
        });
        assert.strictEqual(split.s3Endpoint, "http://rustfs:9000");
        assert.strictEqual(split.s3PublicEndpoint, "https://files.example.com");
      }),
  );
  it.effect.each(["S3_ENDPOINT", "S3_PUBLIC_ENDPOINT"])(
    "refuses a %s that is not a plain http(s) URL",
    (name) =>
      Effect.gen(function* () {
        for (const value of [
          "files.example.com",
          "ftp://files.example.com",
          "https://user:SECRET@files.example.com",
          "https://files.example.com/?region=x",
        ]) {
          const message = yield* messageOfFailure({
            ...productionEnv,
            [name]: value,
          });
          assert.include(
            message,
            `${name} must be an http(s) URL without credentials, query or fragment`,
          );
          assert.notInclude(message, "SECRET");
        }
      }),
  );
});

describe("metrics token", () => {
  const TOKEN = generatedSecret();

  it.effect("is unset by default, leaving /metrics open", () =>
    Effect.gen(function* () {
      for (const env of [
        productionEnv,
        { ...productionEnv, METRICS_BEARER_TOKEN: "" },
      ])
        assert.isUndefined((yield* loadFrom(env)).metricsBearerToken);
    }),
  );
  it.effect("is kept redacted when set", () =>
    Effect.gen(function* () {
      const { metricsBearerToken } = yield* loadFrom({
        ...productionEnv,
        METRICS_BEARER_TOKEN: TOKEN,
      });
      assert.isDefined(metricsBearerToken);
      if (metricsBearerToken === undefined) return;
      assert.strictEqual(Redacted.value(metricsBearerToken), TOKEN);
      assert.notInclude(String(metricsBearerToken), TOKEN);
    }),
  );
  it.effect("follows the secret rules, named without its text", () =>
    Effect.gen(function* () {
      const message = yield* messageOfFailure({
        ...productionEnv,
        METRICS_BEARER_TOKEN: "SHORTTOKEN",
      });
      assert.include(message, "METRICS_BEARER_TOKEN must be at least 32 bytes");
      assert.notInclude(message, "SHORTTOKEN");
    }),
  );
});

describe("gateway limits", () => {
  it.effect("loads configurable gateway limits", () =>
    Effect.gen(function* () {
      const config = yield* loadFrom({
        ...developmentEnv,
        HTTP_LISTEN_BACKLOG: "2048",
        WS_MAX_SETUPS_PER_SECOND: "400",
        DB_POOL_MAX: "3",
        DB_READ_POOL_MAX: "2",
        WS_MAX_CONNECTIONS_PER_USER: "2",
        WS_MAX_CONCURRENT_SETUPS: "16",
        WS_HEARTBEAT_MS: "50",
      });
      assert.strictEqual(config.httpListenBacklog, 2048);
      assert.strictEqual(config.wsMaxSetupsPerSecond, 400);
      assert.strictEqual(config.dbPoolMax, 3);
      assert.strictEqual(config.dbReadPoolMax, 2);
      assert.strictEqual(config.wsMaxConnectionsPerUser, 2);
      assert.strictEqual(config.wsMaxConcurrentSetups, 16);
      assert.strictEqual(config.wsHeartbeatMs, 50);
    }),
  );
  it.effect("bounds concurrent connection setups at 256 by default", () =>
    Effect.gen(function* () {
      const config = yield* loadFrom(developmentEnv);
      assert.strictEqual(config.wsMaxConcurrentSetups, 256);
      assert.strictEqual(config.httpListenBacklog, 4096);
      assert.strictEqual(config.wsMaxSetupsPerSecond, 200);
    }),
  );
  it.effect("loads the payload cap and rate limits load tests tune", () =>
    Effect.gen(function* () {
      const config = yield* loadFrom({
        ...developmentEnv,
        WS_MAX_PAYLOAD_BYTES: "1024",
        RATE_LIMIT_MESSAGES_PER_USER_PER_MIN: "600",
        RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN: "1200",
        RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC: "50",
        RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN: "5000",
        RATE_LIMIT_SEARCHES_PER_USER_PER_MIN: "120",
      });
      assert.deepInclude(config, {
        wsMaxPayloadBytes: 1024,
        rateLimitMessagesPerUserPerMin: 600,
        rateLimitMessagesPerChannelPerMin: 1200,
        rateLimitStreamFramesPerUserPerSec: 50,
        rateLimitSyncChannelsPerUserPerMin: 5000,
        rateLimitSearchesPerUserPerMin: 120,
      });
    }),
  );
  it.effect("defaults to the production payload cap and rate limits", () =>
    Effect.gen(function* () {
      const config = yield* loadFrom(developmentEnv);
      assert.deepInclude(config, {
        wsMaxPayloadBytes: 65536,
        rateLimitMessagesPerUserPerMin: 30,
        rateLimitMessagesPerChannelPerMin: 60,
        rateLimitStreamFramesPerUserPerSec: 10,
        rateLimitSyncChannelsPerUserPerMin: 1000,
        rateLimitSearchesPerUserPerMin: 30,
      });
    }),
  );
  it.effect("loads the listener's connections and backlog", () =>
    Effect.gen(function* () {
      assert.deepInclude(yield* loadFrom(developmentEnv), {
        listenerConnections: 4,
        listenerBacklog: 10_000,
      });
      const config = yield* loadFrom({
        ...developmentEnv,
        LISTENER_CONNECTIONS: "2",
        LISTENER_BACKLOG: "500",
      });
      assert.deepInclude(config, {
        listenerConnections: 2,
        listenerBacklog: 500,
      });
    }),
  );
  it.effect("accepts one listener per shard and rejects empty lanes", () =>
    Effect.gen(function* () {
      assert.strictEqual(
        (yield* loadFrom({ ...developmentEnv, LISTENER_CONNECTIONS: "256" }))
          .listenerConnections,
        256,
      );
      for (const count of [257, 259, 260])
        assert.include(
          yield* messageOfFailure({
            ...developmentEnv,
            LISTENER_CONNECTIONS: String(count),
          }),
          "at most 256",
        );
    }),
  );
  it.effect.each([
    "LISTENER_CONNECTIONS",
    "LISTENER_BACKLOG",
    "HTTP_LISTEN_BACKLOG",
    "WS_MAX_SETUPS_PER_SECOND",
  ])("rejects %s=0", (name) =>
    Effect.gen(function* () {
      const message = yield* messageOfFailure({
        ...developmentEnv,
        [name]: "0",
      });
      assert.include(message, name);
    }),
  );
  it.effect.each(["0", "-1", "1.5", "many"])(
    "rejects DB_POOL_MAX=%s",
    (value) =>
      Effect.gen(function* () {
        const message = yield* messageOfFailure({
          ...developmentEnv,
          DB_POOL_MAX: value,
        });
        assert.include(message, "DB_POOL_MAX");
      }),
  );
  it.effect("limits a channel to 100 members unless configured", () =>
    Effect.gen(function* () {
      assert.strictEqual(
        (yield* loadFrom(developmentEnv)).channelMaxMembers,
        100,
      );
      const configured = yield* loadFrom({
        ...developmentEnv,
        CHANNEL_MAX_MEMBERS: "250",
      });
      assert.strictEqual(configured.channelMaxMembers, 250);
    }),
  );
  it.effect(
    "gives a user 30 uploads a minute, and 20 uploads or 256 MiB waiting for a message, unless configured",
    () =>
      Effect.gen(function* () {
        assert.deepInclude(yield* loadFrom(developmentEnv), {
          rateLimitUploadsPerUserPerMin: 30,
          uploadPendingMaxPerUser: 20,
          uploadPendingMaxBytesPerUser: 256 * 1024 * 1024,
        });
        const configured = yield* loadFrom({
          ...developmentEnv,
          RATE_LIMIT_UPLOADS_PER_USER_PER_MIN: "5",
          UPLOAD_PENDING_MAX_PER_USER: "3",
          UPLOAD_PENDING_MAX_BYTES_PER_USER: "1048576",
        });
        assert.deepInclude(configured, {
          rateLimitUploadsPerUserPerMin: 5,
          uploadPendingMaxPerUser: 3,
          uploadPendingMaxBytesPerUser: 1048576,
        });
      }),
  );
  it.effect.each([
    "RATE_LIMIT_UPLOADS_PER_USER_PER_MIN",
    "UPLOAD_PENDING_MAX_PER_USER",
    "UPLOAD_PENDING_MAX_BYTES_PER_USER",
  ])("rejects %s=0", (name) =>
    Effect.gen(function* () {
      const message = yield* messageOfFailure({
        ...developmentEnv,
        [name]: "0",
      });
      assert.include(message, name);
    }),
  );
  it.effect.each(["0", "-1", "1.5", "many"])(
    "rejects CHANNEL_MAX_MEMBERS=%s",
    (value) =>
      Effect.gen(function* () {
        const message = yield* messageOfFailure({
          ...developmentEnv,
          CHANNEL_MAX_MEMBERS: value,
        });
        assert.include(message, "CHANNEL_MAX_MEMBERS");
      }),
  );
  it.effect("keeps the query-token fallback off unless explicitly true", () =>
    Effect.gen(function* () {
      const isEnabled = (value: string) =>
        loadFrom({ ...developmentEnv, WS_ALLOW_QUERY_TOKEN: value }).pipe(
          Effect.map((config) => config.wsAllowQueryToken),
        );
      assert.isFalse((yield* loadFrom(developmentEnv)).wsAllowQueryToken);
      assert.isFalse(yield* isEnabled("false"));
      assert.isFalse(yield* isEnabled("1"));
      assert.isTrue(yield* isEnabled("true"));
    }),
  );
});

describe("CORS origins", () => {
  const corsOriginsOf = (env: Record<string, string>) =>
    loadFrom(env).pipe(Effect.map((config) => config.corsOrigins));

  it.effect("parses an allowlist and trims entries", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* corsOriginsOf({
          ...developmentEnv,
          CORS_ORIGINS: " https://a.example , https://b.example,",
        }),
        ["https://a.example", "https://b.example"],
      );
    }),
  );
  it.effect("allows every origin for *", () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* corsOriginsOf({ ...developmentEnv, CORS_ORIGINS: "*" }),
        true,
      );
    }),
  );
  it.effect("defaults to the local examples in development", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* corsOriginsOf(without(developmentEnv, "CORS_ORIGINS")),
        ["http://localhost:3000", "http://127.0.0.1:3000"],
      );
    }),
  );
  it.effect("fails closed when unset in production", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* corsOriginsOf(without(productionEnv, "CORS_ORIGINS")),
        [],
      );
    }),
  );
});

it.effect(
  "authorization snapshots default on, support off and reject misspelled modes",
  () =>
    Effect.gen(function* () {
      assert.strictEqual(
        (yield* loadFrom(developmentEnv)).authorizationSnapshots,
        "on",
      );
      assert.strictEqual(
        (yield* loadFrom({ ...developmentEnv, AUTHORIZATION_SNAPSHOTS: "off" }))
          .authorizationSnapshots,
        "off",
      );
      assert.include(
        yield* messageOfFailure({
          ...developmentEnv,
          AUTHORIZATION_SNAPSHOTS: "false",
        }),
        "AUTHORIZATION_SNAPSHOTS",
      );
    }),
);

it.effect("snapshot channel capacity is configurable and positive", () =>
  Effect.gen(function* () {
    assert.strictEqual(
      (yield* loadFrom(developmentEnv)).authorizationSnapshotChannels,
      30000,
    );
    assert.strictEqual(
      (yield* loadFrom({
        ...developmentEnv,
        AUTHORIZATION_SNAPSHOT_CHANNELS: "40000",
      })).authorizationSnapshotChannels,
      40000,
    );
    for (const value of ["0", "-1", "1.5"])
      assert.include(
        yield* messageOfFailure({
          ...developmentEnv,
          AUTHORIZATION_SNAPSHOT_CHANNELS: value,
        }),
        "AUTHORIZATION_SNAPSHOT_CHANNELS",
      );
  }),
);

it.effect("snapshot member budget is configurable and positive", () =>
  Effect.gen(function* () {
    assert.strictEqual(
      (yield* loadFrom(developmentEnv)).authorizationSnapshotMembers,
      500000,
    );
    assert.strictEqual(
      (yield* loadFrom({
        ...developmentEnv,
        AUTHORIZATION_SNAPSHOT_MEMBERS: "600000",
      })).authorizationSnapshotMembers,
      600000,
    );
    for (const value of ["0", "-1", "1.5"])
      assert.include(
        yield* messageOfFailure({
          ...developmentEnv,
          AUTHORIZATION_SNAPSHOT_MEMBERS: value,
        }),
        "AUTHORIZATION_SNAPSHOT_MEMBERS",
      );
  }),
);

it.effect("loads LISTEN probe defaults and explicit escalation bounds", () =>
  Effect.gen(function* () {
    const defaults = yield* loadFrom(developmentEnv);
    assert.strictEqual(defaults.listenerProbeIntervalMs, 30_000);
    assert.strictEqual(defaults.listenerProbeTimeoutMs, 2000);
    assert.strictEqual(defaults.listenerProbeHardTimeoutMs, 20_000);
    const configured = yield* loadFrom({
      ...developmentEnv,
      LISTENER_PROBE_INTERVAL_MS: "5000",
      LISTENER_PROBE_TIMEOUT_MS: "1000",
      LISTENER_PROBE_HARD_TIMEOUT_MS: "15000",
    });
    assert.strictEqual(configured.listenerProbeIntervalMs, 5000);
    assert.strictEqual(configured.listenerProbeTimeoutMs, 1000);
    assert.strictEqual(configured.listenerProbeHardTimeoutMs, 15_000);
    assert.include(
      yield* messageOfFailure({
        ...developmentEnv,
        LISTENER_PROBE_HARD_TIMEOUT_MS: "1000",
      }),
      "must be at least LISTENER_PROBE_TIMEOUT_MS",
    );
  }),
);

it.effect.each([
  "LISTENER_PROBE_INTERVAL_MS",
  "LISTENER_PROBE_TIMEOUT_MS",
  "LISTENER_PROBE_HARD_TIMEOUT_MS",
])("rejects a nonpositive %s", (name) =>
  Effect.gen(function* () {
    assert.include(
      yield* messageOfFailure({ ...developmentEnv, [name]: "0" }),
      name,
    );
  }),
);
