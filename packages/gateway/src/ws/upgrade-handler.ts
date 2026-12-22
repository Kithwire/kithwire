import { WS_PROTOCOL } from "@kithwire/chat-core";
import { ServerResponse, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { Effect, Layer, type Fiber } from "effect";
import { WebSocketServer, type Server as WsServer } from "ws";
import { GatewayConfig, type Config } from "../config";
import { ConnectionSetup } from "./connection-setup";
import { GatewayHttpServer } from "./gateway-http-server";
import { handshakeRejection } from "./handshake";
import { HeartbeatSockets } from "./heartbeat-web-socket";
import { SocketRuntime } from "./socket-runtime";
import { credentialToken, requestUrl } from "./upgrade-credentials";

const respond = (
  request: IncomingMessage,
  socket: Socket,
  status: number,
  body = "",
  headers: Record<string, string> = {},
) => {
  if (socket.destroyed || !socket.writable) return;
  const response = new ServerResponse(request);
  response.assignSocket(socket);
  response.once("finish", () => socket.end());
  response.writeHead(status, headers);
  response.end(body);
};

const validateUpgrade = (
  request: IncomingMessage,
  socket: Socket,
  config: Config,
): string | undefined => {
  const input = {
    url: request.url ?? "/",
    method: request.method ?? "GET",
    headers: Object.fromEntries(
      Object.entries(request.headers).map(([key, value]) => [
        key,
        Array.isArray(value) ? value.join(", ") : value,
      ]),
    ),
  };
  let path: string;
  try {
    path = requestUrl(input).pathname;
  } catch {
    socket.destroy();
    return;
  }
  if (path !== "/ws") {
    socket.destroy();
    return;
  }
  const rejected = handshakeRejection(input);
  if (rejected) {
    respond(request, socket, rejected.status, rejected.message, {
      "content-type": "text/plain",
      ...rejected.headers,
    });
    return;
  }
  const token = credentialToken(input, config);
  if (!token) respond(request, socket, 401);
  return token;
};

const startSetup = (
  request: IncomingMessage,
  socket: Socket,
  head: Buffer,
  token: string,
  wss: WsServer<HeartbeatSockets["Service"]["WebSocket"]>,
  setup: ConnectionSetup["Service"],
  runtime: SocketRuntime["Service"],
) => {
  let fiber: Fiber.Fiber<void> | undefined;
  let handedOff = false;
  const closed = () => fiber?.interruptUnsafe();
  socket.once("close", closed);
  fiber = runtime.run(
    setup.accept({
      token,
      refuse: (status, retryAfter) => {
        handedOff = true;
        respond(
          request,
          socket,
          status,
          status === 500
            ? JSON.stringify({ error: "Internal server error" })
            : "",
          status === 500
            ? { "content-type": "application/json" }
            : retryAfter
              ? { "retry-after": "1" }
              : {},
        );
      },
      upgrade: (opened) =>
        Effect.callback<void>((resume) => {
          wss.handleUpgrade(request, socket, head, (ws) => {
            handedOff = true;
            opened(ws);
            resume(Effect.void);
          });
        }),
    }),
  );
  fiber.addObserver(() => {
    socket.off("close", closed);
    if (!handedOff) socket.destroy();
  });
  if (socket.destroyed) fiber.interruptUnsafe();
};

// Validation is synchronous; only admitted setup and active work enter Effect.
export const WsUpgrades = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* GatewayHttpServer;
    const config = yield* GatewayConfig;
    const heartbeat = yield* HeartbeatSockets;
    const setup = yield* ConnectionSetup;
    const runtime = yield* SocketRuntime;
    const wss = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new WebSocketServer({
            noServer: true,
            clientTracking: false,
            WebSocket: heartbeat.WebSocket,
            // Never echo the credential subprotocol.
            handleProtocols: (protocols) =>
              protocols.has(WS_PROTOCOL) && WS_PROTOCOL,
            maxPayload: config.wsMaxPayloadBytes,
          }),
      ),
      (value) =>
        Effect.callback<void>((resume) =>
          value.close(() => resume(Effect.void)),
        ),
    );
    const upgrade = (
      request: IncomingMessage,
      socket: Socket,
      head: Buffer,
    ) => {
      // Node removes its HTTP error listener before emitting upgrade. Keep
      // errors handled through authentication, refusals and the close event.
      socket.on("error", () => {});
      const token = validateUpgrade(request, socket, config);
      if (token) startSetup(request, socket, head, token, wss, setup, runtime);
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => server.on("upgrade", upgrade)),
      () => Effect.sync(() => server.off("upgrade", upgrade)),
    );
  }),
);
