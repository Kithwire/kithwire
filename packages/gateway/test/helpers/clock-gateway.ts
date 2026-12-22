import { Writable } from "node:stream";
import { Context, Effect, Layer } from "effect";
import { HttpServer } from "effect/http";
import { TestClock } from "effect/testing";
import { GATEWAY_OPTION_DEFAULTS } from "../../src/gateway";
import { gatewayProgram } from "../../src/gateway-program";
import { testConfig, type TestConfigOverrides } from "./gateway";

// The real HTTP/WS/SQL gateway in the test scope, with time held still until
// TestClock advances it. Socket setup and request latency consume no lifetime
// or rate budget. Scope cleanup stops the gateway without a virtual drain wait.
export const clockGateway = (overrides: TestConfigOverrides = {}) =>
  Effect.gen(function* () {
    const now = Math.floor(Date.now() / 1000) * 1000;
    yield* TestClock.setTime(now);
    const logs: Array<Record<string, unknown>> = [];
    const services = yield* Layer.build(
      gatewayProgram(testConfig(overrides), {
        ...GATEWAY_OPTION_DEFAULTS,
        drainMs: 0,
        host: "127.0.0.1",
        logDestination: new Writable({
          write(chunk, _encoding, done) {
            logs.push(JSON.parse(chunk.toString()));
            done();
          },
        }),
      }),
    );
    const { address } = Context.get(services, HttpServer.HttpServer);
    if (address._tag === "UnixPathAddress")
      return yield* Effect.die("Expected TCP listener");
    return {
      now,
      logs,
      httpUrl: `http://127.0.0.1:${address.port}`,
      wsUrl: `ws://127.0.0.1:${address.port}/ws`,
    };
  });
