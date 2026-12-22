import type { Writable } from "node:stream";
import { Cause, Context, Effect, Exit, Layer, Scope } from "effect";
import { HttpServer } from "effect/http";
import type { Config } from "./config";
import { DEFAULT_FANOUT_RETRY } from "./fanout/fanout-retry";
import {
  gatewayProgram,
  type GatewayTimings,
  type ProgramOptions,
} from "./gateway-program";

export type { GatewayTimings };

export interface GatewayOptions extends GatewayTimings {
  host: string;
  logDestination?: Writable;
}

export const GATEWAY_OPTION_DEFAULTS: GatewayTimings = {
  drainMs: 2000,
  fanoutRetry: DEFAULT_FANOUT_RETRY,
  pingIntervalMs: 15_000,
};

export interface Gateway {
  port: number;
  stop(): Promise<void>;
}

// Starts the gateway program in a scope of its own, for tests and other
// callers outside an Effect program: the bound port, and a `stop` that closes
// the scope, once. A failed start releases what it had built.
export async function startGateway(
  config: Config,
  { logDestination = process.stdout, ...options }: GatewayOptions,
): Promise<Gateway> {
  const program: ProgramOptions = { ...options, logDestination };
  const scope = await Effect.runPromise(Scope.make());
  const stopped = () => Effect.runPromise(Scope.close(scope, Exit.void));
  const started = await Effect.runPromiseExit(
    Layer.buildWithScope(gatewayProgram(config, program), scope),
  );
  if (Exit.isFailure(started)) {
    await stopped();
    // Some errors (ServeError) carry their reason only in the cause.
    throw new Error(Cause.pretty(started.cause), {
      cause: Cause.squash(started.cause),
    });
  }
  const services = started.value;
  const { address } = Context.get(services, HttpServer.HttpServer);
  if (address._tag === "UnixPathAddress") {
    await stopped();
    throw new Error("Gateway is listening on a unix socket, not a port");
  }

  let stopping: Promise<void> | undefined;
  return {
    port: address.port,
    stop: () => {
      stopping ??= stopped();
      return stopping;
    },
  };
}
