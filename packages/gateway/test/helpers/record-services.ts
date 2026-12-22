import { Layer } from "effect";
import { gatewayLayer } from "../../src/gateway-layer";
import { DEFAULT_FANOUT_RETRY } from "../../src/fanout/fanout-retry";
import { HeartbeatSockets } from "../../src/ws/heartbeat-web-socket";
import { SocketRuntime } from "../../src/ws/socket-runtime";
import { testConfig } from "./gateway";

export const recordServices = Layer.mergeAll(
  SocketRuntime.layer,
  HeartbeatSockets.layer(15_000),
).pipe(
  Layer.provideMerge(
    gatewayLayer(testConfig({ wsMaxSetupsPerSecond: 100_000 }), {
      listenerProbe: {
        intervalMs: 3600_000,
        timeoutMs: 2000,
        hardTimeoutMs: 20_000,
      },
      fanoutRetry: DEFAULT_FANOUT_RETRY,
    }),
  ),
);
