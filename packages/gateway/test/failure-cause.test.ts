import { Writable } from "node:stream";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Cause, Effect, Schema } from "effect";
import { SqlError } from "effect/sql";
import { describe, expect, it } from "vitest";
import { Access } from "../src/auth/access";
import { logFailureCause } from "../src/observability/failure-cause";
import { jsonLoggerLayer } from "../src/observability/json-logger";
import { deliveryFixture } from "./helpers/delivery-fixture";

const privateMarker = "private-jwt-and-request-body-must-never-appear";
function databaseFailure() {
  const error = Object.assign(new Error(privateMarker), {
    code: "53300",
    detail: privateMarker,
    parameters: [privateMarker],
  });
  error.stack = `Error: ${privateMarker}\n    at query (/workspace/packages/gateway/src/db/sessions.ts:42:7)`;
  return new SqlError.SqlError({
    reason: new SqlError.ConnectionError({
      cause: error,
      message: privateMarker,
    }),
  });
}
function capturedJson() {
  const records: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk, _encoding, done) {
      records.push(JSON.parse(chunk.toString()));
      done();
    },
  });
  return { records, layer: jsonLoggerLayer(destination) };
}

describe("sanitized failure causes", () => {
  it.each(["Error", "Warn"] as const)(
    "preserves the caller's %s severity",
    async (severity) => {
      const logs = capturedJson();
      await Effect.runPromise(
        logFailureCause(
          "Recovery failed",
          Cause.die(databaseFailure()),
          severity,
        ).pipe(Effect.provide(logs.layer)),
      );
      expect(logs.records).toHaveLength(1);
      expect(logs.records[0]!.level).toBe(severity.toUpperCase());
      expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
    },
  );

  it("retains the nested database class, code and source without credentials or request data", async () => {
    const logs = capturedJson();
    await Effect.runPromise(
      logFailureCause(
        "Database recovery failed",
        Cause.die(databaseFailure()),
      ).pipe(Effect.provide(logs.layer)),
    );
    expect(logs.records).toHaveLength(1);
    const cause = String(logs.records[0]!.cause);
    expect(cause).toContain("SqlError");
    expect(cause).toContain("ConnectionError");
    expect(cause).toContain("53300");
    expect(cause).toContain("database.connection_capacity");
    expect(cause).toContain("packages/gateway/src/db/sessions.ts:42:7");
    expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
  });

  it.each(["ws/session-revocation.ts", "ws/capability-refresh.ts"])(
    "names %s, which logs failure causes, as their source",
    async (file) => {
      const logs = capturedJson();
      const failure = Object.assign(new Error(privateMarker), {
        stack: `Error: ${privateMarker}\n    at run (/app/packages/gateway/src/${file}:7:3)`,
      });
      await Effect.runPromise(
        logFailureCause("Revocation failed", Cause.die(failure)).pipe(
          Effect.provide(logs.layer),
        ),
      );
      expect(String(logs.records[0]!.cause)).toContain(
        `packages/gateway/src/${file}:7:3`,
      );
    },
  );

  it("keeps a code no driver or socket reports out of the log", async () => {
    const logs = capturedJson();
    const failure = Object.assign(new Error(privateMarker), {
      code: "EAUTHORIZATION_CHANGED",
    });
    await Effect.runPromise(
      logFailureCause("Refresh failed", Cause.die(failure)).pipe(
        Effect.provide(logs.layer),
      ),
    );
    expect(String(logs.records[0]!.cause)).not.toContain(
      "EAUTHORIZATION_CHANGED",
    );
  });

  it("distinguishes connection timeouts and decode failures in nested driver causes", async () => {
    const logs = capturedJson();
    const timeout = new SqlError.SqlError({
      reason: new SqlError.ConnectionError({
        cause: new Error("Connection timed out"),
        operation: "connect",
      }),
    });
    const decode = new SqlError.SqlError({
      reason: new SqlError.UnknownError({
        cause: {
          _tag: "PgTypesCodecError",
          message: privateMarker,
          stack: `PgTypesCodecError: ${privateMarker}\n    at decode (/app/node_modules/@effect/sql-pg/dist/PgTypes.js:12:8)`,
        },
        operation: "query",
      }),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* logFailureCause("Connect failed", Cause.die(timeout), "Error");
        yield* logFailureCause("Decode failed", Cause.die(decode), "Error");
      }).pipe(Effect.provide(logs.layer)),
    );
    expect(String(logs.records[0]!.cause)).toContain(
      "database.connection_timeout",
    );
    expect(String(logs.records[0]!.cause)).toContain('"operation":"connect"');
    expect(String(logs.records[1]!.cause)).toContain("database.decode");
    expect(String(logs.records[1]!.cause)).toContain(
      "@effect/sql-pg/PgTypes.js:12:8",
    );
    expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
  });

  it("classifies actual schema failures without formatting the rejected value", async () => {
    const logs = capturedJson();
    const result = await Effect.runPromise(
      Schema.decodeUnknownEffect(Schema.Number)(privateMarker).pipe(
        Effect.flip,
      ),
    );
    await Effect.runPromise(
      logFailureCause("Row decode failed", Cause.fail(result), "Error").pipe(
        Effect.provide(logs.layer),
      ),
    );
    expect(String(logs.records[0]!.cause)).toContain("SchemaError");
    expect(String(logs.records[0]!.cause)).toContain("schema.decode");
    expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
  });

  it("recognizes pool timeouts without publishing driver message text", async () => {
    const logs = capturedJson();
    await Effect.runPromise(
      logFailureCause(
        "Pool acquire failed",
        Cause.die(
          new SqlError.SqlError({
            reason: new SqlError.ConnectionError({
              operation: "acquire",
              cause: new Error("timeout exceeded when trying to connect"),
            }),
          }),
        ),
        "Error",
      ).pipe(Effect.provide(logs.layer)),
    );
    expect(String(logs.records[0]!.cause)).toContain("database.pool_timeout");
    expect(JSON.stringify(logs.records)).not.toContain(
      "timeout exceeded when trying to connect",
    );
  });

  it("drops untrusted stack names, SQL operations and unknown codes while bounding cycles", async () => {
    const logs = capturedJson();
    const failure: Record<string, unknown> = {
      name: privateMarker,
      code: `E${privateMarker}`,
      operation: `SELECT token FROM ${privateMarker}`,
      message: privateMarker,
      stack: `Error: ${privateMarker}\n    at ${privateMarker} (/private/${privateMarker}/packages/gateway/src/db/${privateMarker}.ts:99:2)`,
    };
    failure.cause = failure;
    await Effect.runPromise(
      logFailureCause("Untrusted cause", Cause.die(failure), "Error").pipe(
        Effect.provide(logs.layer),
      ),
    );
    expect(logs.records).toHaveLength(1);
    expect(String(logs.records[0]!.cause)).toContain("gateway/source:99:2");
    expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
    expect(JSON.stringify(logs.records)).not.toContain("SELECT");
    expect(
      String(logs.records[0]!.cause).match(/UnknownFailure/g) || [],
    ).toHaveLength(1);
  });

  it("retains a minified bundle's origin and nested diagnostic category", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kithwire-safe-cause-"));
    try {
      const outfile = join(directory, "dist", "index.mjs");
      const require = createRequire(import.meta.url);
      await build({
        stdin: {
          contents: `
            import { Cause } from "effect";
            import { SqlError } from "effect/sql";
            import { logFailureCause } from ${JSON.stringify(new URL("../src/observability/failure-cause.ts", import.meta.url).pathname)};
            export function logBundledFailure() {
              const error = Object.assign(new Error(${JSON.stringify(privateMarker)}), { code: "53300", detail: ${JSON.stringify(privateMarker)}, parameters: [${JSON.stringify(privateMarker)}] });
              return logFailureCause("Bundled recovery failed", Cause.die(new SqlError.SqlError({ reason: new SqlError.ConnectionError({ cause: error, operation: "connect" }) })), "Error");
            }
          `,
          resolveDir: process.cwd(),
          loader: "ts",
        },
        outfile,
        bundle: true,
        minify: true,
        sourcemap: false,
        platform: "node",
        format: "esm",
        plugins: [
          {
            name: "same-effect-runtime",
            setup(builder) {
              builder.onResolve(
                { filter: /^effect(?:\/sql)?$/ },
                ({ path }) => ({
                  path: require.resolve(path),
                  external: true,
                }),
              );
            },
          },
        ],
      });
      const bundled = await import(pathToFileURL(outfile).href);
      const logs = capturedJson();
      await Effect.runPromise(
        bundled.logBundledFailure().pipe(Effect.provide(logs.layer)),
      );
      expect(logs.records[0]!.level).toBe("ERROR");
      const cause = String(logs.records[0]!.cause);
      expect(cause).toContain("database.connection_capacity");
      expect(cause).toMatch(/dist\/index\.mjs:\d+:\d+/);
      expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
      expect(JSON.stringify(logs.records)).not.toContain(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("retains schema classification while removing the rejected value and arbitrary error fields", async () => {
    const logs = capturedJson();
    await Effect.runPromise(
      logFailureCause(
        "Schema decode failed",
        Cause.fail({
          _tag: "SchemaError",
          message: privateMarker,
          issue: { actual: privateMarker },
        }),
      ).pipe(Effect.provide(logs.layer)),
    );
    expect(String(logs.records[0]!.cause)).toContain("SchemaError");
    expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
  });

  it("includes safe causes on a SQL parameter failure of Access shared-resource authorization", async () => {
    const fixture = deliveryFixture(1);
    for (const principal of fixture.principals)
      principal.expiresAt = Date.now() + 3600000;
    const logs = capturedJson();
    // The UUID-array codec rejects the private input before reaching Postgres.
    const unreadable = privateMarker;
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* Access).delivery(fixture.principals, [
          unreadable,
        ]);
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      ),
    );
    expect(result.channels.size).toBe(0);
    expect(result.active.size).toBe(1);
    expect(result.unavailableChannels.has(unreadable)).toBe(true);
    const failure = logs.records.find(
      (record) => record.message === "Broadcast channel authorization failed",
    );
    expect(failure).toBeDefined();
    expect(String(failure!.cause)).toContain("SqlError");
    expect(String(failure!.cause)).toContain("PgTypesCodecError");
    expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
  });

  it("retains decode classification when a persisted delivery resource violates its schema", async () => {
    const fixture = deliveryFixture(1);
    fixture.principals[0]!.expiresAt = Date.now() + 3600000;
    const logs = capturedJson();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* fixture.setPolicy({ preset: privateMarker });
        return yield* (yield* Access).delivery(fixture.principals, [
          fixture.channels[0]!.id,
        ]);
      }).pipe(
        Effect.provide(fixture.authorization),
        Effect.provide(logs.layer),
      ),
    );
    expect(result.active.size).toBe(1);
    expect(result.channels.size).toBe(0);
    expect(result.unavailableChannels.has(fixture.channels[0]!.id)).toBe(true);
    const cause = logs.records.find(
      (record) => record.message === "Broadcast channel authorization failed",
    )!.cause;
    expect(String(cause)).toContain("schema.decode");
    expect(JSON.stringify(logs.records)).not.toContain(privateMarker);
  });
});
