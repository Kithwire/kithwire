import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer } from "effect";
import type { SqlClient, SqlError } from "effect/sql";
import { GatewayConfig } from "../config";
import { makeGatewayTypes } from "./pg-codecs";

// The connection URL's application_name is honoured by PgClient.
const writeClientLayer: Layer.Layer<
  PgClient.PgClient | SqlClient.SqlClient,
  SqlError.SqlError,
  GatewayConfig
> = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* GatewayConfig;
    return PgClient.layer({
      url: config.databaseUrl,
      maxConnections: config.dbPoolMax,
      types: makeGatewayTypes(),
    });
  }),
);

export class ReadDatabase extends Context.Service<
  ReadDatabase,
  PgClient.PgClient
>()("@kithwire/gateway/db/ReadDatabase") {}

export class NotifyDatabase extends Context.Service<
  NotifyDatabase,
  PgClient.PgClient
>()("@kithwire/gateway/db/NotifyDatabase") {}

const readClientLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* GatewayConfig;
    return Layer.effect(ReadDatabase, PgClient.PgClient).pipe(
      Layer.provide(
        PgClient.layer({
          url: config.databaseUrl,
          maxConnections: config.dbReadPoolMax,
          types: makeGatewayTypes(),
          startupParameters: { default_transaction_read_only: "on" },
        }),
      ),
    );
  }),
);

export const notifyClientLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* GatewayConfig;
    return Layer.effect(NotifyDatabase, PgClient.PgClient).pipe(
      Layer.provide(
        PgClient.layer({
          url: config.databaseUrl,
          maxConnections: 1,
          types: makeGatewayTypes(),
          startupParameters: {
            synchronous_commit: "off",
            statement_timeout: "2000",
            lock_timeout: "1000",
          },
        }),
      ),
    );
  }),
);

export const postgresClientLayer = Layer.mergeAll(
  writeClientLayer,
  readClientLayer,
);
