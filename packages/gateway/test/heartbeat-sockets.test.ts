import { Metrics } from "../src/observability/metrics";
import type { AddressInfo } from "node:net";
import { Effect } from "effect";
import WebSocket, { WebSocketServer } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type HeartbeatWebSocket,
  HeartbeatSockets,
} from "../src/ws/heartbeat-web-socket";

// Exercise per-socket liveness over real TCP, independent of scheduling.
let sockets: HeartbeatSockets["Service"];
let server: WebSocketServer;

beforeEach(async () => {
  sockets = Effect.runSync(
    HeartbeatSockets.useSync((service) => service).pipe(
      Effect.provide(HeartbeatSockets.layer(15_000)),
      Effect.provide(Metrics.layer),
    ),
  );
  server = new WebSocketServer({ port: 0, WebSocket: sockets.WebSocket });
  server.on("connection", (socket) => {
    socket.once("close", sockets.addUnsafe(socket as HeartbeatWebSocket));
  });
  await new Promise((resolve) => server.once("listening", resolve));
});

afterEach(async () => {
  Effect.runSync(sockets.terminateAll);
  await new Promise((resolve) => server.close(resolve));
});

const ping = () => {
  for (const socket of server.clients)
    (socket as HeartbeatWebSocket).pingOrTerminate();
};

// A connected client that never answers pings, and its server end.
async function connect() {
  const accepted = new Promise<HeartbeatWebSocket>((resolve) =>
    server.once("connection", resolve),
  );
  const { port } = server.address() as AddressInfo;
  const client = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: false });
  await new Promise((resolve) => client.once("open", resolve));
  return { client, server: await accepted };
}

const closed = (client: WebSocket) =>
  new Promise<number>((resolve) => client.once("close", resolve));

const received = (socket: WebSocket) =>
  new Promise((resolve) => socket.once("message", resolve));

describe("HeartbeatWebSocket.pingOrTerminate", () => {
  it("terminates a client that neither answered the previous ping nor sent anything since", async () => {
    const { client } = await connect();
    const ended = closed(client);
    ping();
    ping();
    expect(await ended).toBe(1006);
  });

  it("keeps a client that answered the previous ping", async () => {
    const { client, server: end } = await connect();
    const answered = new Promise((resolve) => end.once("pong", resolve));
    client.on("ping", (data) => client.pong(data));
    ping();
    await answered;
    ping();
    expect(end.readyState).toBe(WebSocket.OPEN);
  });

  it("keeps a client that sent anything since the previous ping, though it never answers pings", async () => {
    const { client, server: end } = await connect();
    ping();
    const read = received(end);
    client.send("frame");
    await read;
    ping();
    expect(end.readyState).toBe(WebSocket.OPEN);

    const ended = closed(client);
    ping();
    expect(await ended).toBe(1006);
  });

  it("keeps a client while the gateway is not reading its socket, and judges it again once reading resumes", async () => {
    const { client, server: end } = await connect();
    end.pause();
    for (let round = 0; round < 3; round++) ping();
    expect(end.readyState).toBe(WebSocket.OPEN);

    end.resume();
    const ended = closed(client);
    ping();
    expect(await ended).toBe(1006);
  });
});
