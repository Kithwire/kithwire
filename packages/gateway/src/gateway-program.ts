import type { Writable } from "node:stream";
import { ByteSize, Layer } from "effect";
import { HttpIncomingMessage, HttpRouter } from "effect/http";
import type { Config } from "./config";
import type { ListenerProbeOptions } from "./db/pg-listener";
import type { FanoutRetryOptions } from "./fanout/fanout-retry";
import { gatewayLayer } from "./gateway-layer";
import { jsonLoggerLayer } from "./observability/json-logger";
import { withRequestContext } from "./observability/request-context";
import { restRoutesLayer } from "./rest/server/rest-routes";
import { ConnectionSetup } from "./ws/connection-setup";
import { gatewayHttpServerLayer } from "./ws/gateway-http-server";
import { HeartbeatSockets } from "./ws/heartbeat-web-socket";
import { SocketRuntime } from "./ws/socket-runtime";
import { WsUpgrades } from "./ws/upgrade-handler";
import { webSocketTransportLayer } from "./ws/web-socket-transport";

export interface GatewayTimings {
  drainMs: number;
  listenerProbe?: ListenerProbeOptions;
  fanoutRetry: FanoutRetryOptions;
  pingIntervalMs: number;
}

export interface ProgramOptions extends GatewayTimings {
  host: string;
  logDestination: Writable;
}

// Requests with a body above this are refused.
const MAX_BODY = ByteSize.mebibytes(1);

// The whole gateway as one layer, launched by main and started by the tests.
// Layers are released top first, so a stop ends in this order: connected
// clients are told and closed while the database is still up, then the HTTP
// server stops accepting and in-flight requests finish, then the listener and
// the pool go.
export const gatewayProgram = (
  config: Config,
  {
    host,
    drainMs,
    listenerProbe,
    fanoutRetry,
    pingIntervalMs,
    logDestination,
  }: ProgramOptions,
) => {
  const routes = HttpRouter.serve(restRoutesLayer, {
    disableLogger: true,
    middleware: withRequestContext,
  }).pipe(
    Layer.provide(Layer.succeed(HttpIncomingMessage.MaxBodySize)(MAX_BODY)),
  );

  const options = { host, port: config.port };
  const server = WsUpgrades.pipe(
    Layer.provideMerge(ConnectionSetup.layer),
    Layer.provideMerge(SocketRuntime.layer),
    Layer.provideMerge(
      routes.pipe(Layer.provideMerge(gatewayHttpServerLayer(options))),
    ),
    Layer.provideMerge(HeartbeatSockets.layer(pingIntervalMs)),
  );

  return webSocketTransportLayer({ drainMs }).pipe(
    Layer.provideMerge(server),
    Layer.provideMerge(
      gatewayLayer(config, {
        listenerProbe: listenerProbe ?? {
          intervalMs: config.listenerProbeIntervalMs,
          timeoutMs: config.listenerProbeTimeoutMs,
          hardTimeoutMs: config.listenerProbeHardTimeoutMs,
        },
        fanoutRetry,
      }),
    ),
    Layer.provide(jsonLoggerLayer(logDestination)),
  );
};
