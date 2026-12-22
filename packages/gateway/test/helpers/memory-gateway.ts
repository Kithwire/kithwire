import { Writable } from "node:stream";
import { Context, Effect, Exit, Layer, Option, Scope } from "effect";
import { HttpServer } from "effect/http";
import { Statement } from "effect/sql";
import { gatewayProgram } from "../../src/gateway-program";
import { DEFAULT_FANOUT_RETRY } from "../../src/fanout/fanout-retry";
import { SocketRuntime } from "../../src/ws/socket-runtime";
import { testConfig } from "./gateway";
import { makeStatementProbe } from "./statement-probe";

// Same production program; expose completion barriers, without retaining log records.
export async function startMemoryGateway() {
  const scope = await Effect.runPromise(Scope.make());
  const probe = makeStatementProbe();
  const config = testConfig({
    wsMaxSetupsPerSecond: 100_000,
    wsHeartbeatMs: 1,
  });
  const program = gatewayProgram(config, {
    host: "127.0.0.1",
    drainMs: 1,
    pingIntervalMs: 15_000,
    fanoutRetry: DEFAULT_FANOUT_RETRY,
    logDestination: new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    }),
  }).pipe(
    Layer.provide(
      Layer.succeed(Statement.CurrentTransformer, probe.transformer),
    ),
  );
  const services = await Effect.runPromise(
    Layer.buildWithScope(program, scope),
  );
  const runtime = Option.getOrThrow(Context.getOption(services, SocketRuntime));
  const address = Context.get(services, HttpServer.HttpServer).address;
  if (address._tag === "UnixPathAddress")
    throw new Error("Expected TCP address");
  const port = address.port;
  return {
    probe,
    runtimeSize: () => Effect.runPromise(runtime.size),
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    httpUrl: `http://127.0.0.1:${port}`,
    stop: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
