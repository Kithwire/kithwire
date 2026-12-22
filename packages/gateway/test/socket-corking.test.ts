import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { HeartbeatWebSocket } from "../src/ws/heartbeat-web-socket";

interface Accepted {
  readonly socket: HeartbeatWebSocket;
  // The TCP socket under it, as the HTTP server handed it to the upgrade.
  readonly transport: Duplex;
}

const servers: Server[] = [];
const clients: WebSocket[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

// A server whose sockets are HeartbeatWebSockets, and one client of it.
const connect = async () => {
  const wss = new WebSocketServer({
    noServer: true,
    WebSocket: HeartbeatWebSocket,
  });
  const server = createServer();
  servers.push(server);
  const accepted = new Promise<Accepted>((resolve) =>
    server.on("upgrade", (request, transport, head) =>
      wss.handleUpgrade(request, transport, head, (socket) =>
        resolve({ socket: socket as HeartbeatWebSocket, transport }),
      ),
    ),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const client = new WebSocket(`ws://127.0.0.1:${port}`);
  clients.push(client);
  const received: string[] = [];
  client.on("message", (data) => received.push(String(data)));
  const closed = new Promise<number>((resolve) =>
    client.once("close", (code) => resolve(code)),
  );
  await new Promise((resolve) => client.once("open", resolve));
  return { ...(await accepted), client, received, closed };
};

const arrived = (received: string[], count: number) =>
  expect.poll(() => received.length).toBe(count);

const turn = () => new Promise((resolve) => setImmediate(resolve));

describe("socket write corking", () => {
  it("holds the frames sent in one tick and then sends them in order", async () => {
    const { socket, transport, received } = await connect();
    const frames = ["first", "second", "third"];

    for (const frame of frames) socket.send(frame);
    const heldInTick = transport.writableCorked;
    await turn();

    expect(heldInTick).toBe(1);
    expect(transport.writableCorked).toBe(0);
    await arrived(received, 3);
    expect(received).toEqual(frames);
  });

  it("corks again for the frames of a later tick", async () => {
    const { socket, transport, received } = await connect();

    socket.send("one");
    await turn();
    socket.send("two");
    const heldInSecondTick = transport.writableCorked;
    await turn();

    expect(heldInSecondTick).toBe(1);
    await arrived(received, 2);
    expect(received).toEqual(["one", "two"]);
  });

  it("delivers the frames of the tick before a close sent in it", async () => {
    const { socket, received, closed } = await connect();

    socket.send("last words");
    socket.close(4001, "session_revoked");

    expect(await closed).toBe(4001);
    expect(received).toEqual(["last words"]);
  });
});

const stream = (text: string) =>
  JSON.stringify({
    type: "stream.updated",
    channel_id: "channel",
    stream_id: "turn",
    sender_id: "agent",
    kind: "text",
    text,
  });
const ended = JSON.stringify({
  type: "stream.ended",
  channel_id: "channel",
  stream_id: "turn",
  sender_id: "agent",
  status: "cancelled",
});

describe("socket Stream backpressure", () => {
  it("keeps every snapshot in an unloaded tick", async () => {
    const { socket, received } = await connect();
    const frames = [stream("one"), stream("two"), stream("three"), ended];
    for (const frame of frames) socket.send(frame);
    await arrived(received, frames.length);
    expect(received).toEqual(frames);
  });

  it("coalesces pending snapshots in place until TCP drains, preserving other frames and the end", async () => {
    const { socket, transport, received } = await connect();
    const padding = "x".repeat(transport.writableHighWaterMark * 2);
    socket.send(padding);
    expect(transport.writableNeedDrain).toBe(true);
    socket.send(stream("old"));
    socket.send("persisted message");
    socket.send(stream("new"));
    socket.send(ended);
    socket.send("after end");
    await arrived(received, 5);
    expect(received).toEqual([
      padding,
      stream("new"),
      "persisted message",
      ended,
      "after end",
    ]);
  });

  it("flushes retained frames before a graceful close", async () => {
    const { socket, transport, received, closed } = await connect();
    const padding = "x".repeat(transport.writableHighWaterMark * 2);
    socket.send(padding);
    socket.send(stream("old"));
    socket.send("persisted message");
    socket.send(stream("final"));
    socket.send(ended);
    socket.close(1001, "done");
    expect(await closed).toBe(1001);
    expect(received).toEqual([
      padding,
      stream("final"),
      "persisted message",
      ended,
    ]);
  });
});

it("keeps a ping behind queued data through corking and TCP backpressure", async () => {
  const { socket, transport, client } = await connect();
  const order: string[] = [];
  client.on("message", (data) => order.push(String(data)));
  client.on("ping", () => order.push("ping"));
  const padding = "x".repeat(transport.writableHighWaterMark * 2);
  socket.send(padding);
  expect(transport.writableNeedDrain).toBe(true);
  socket.send("persisted before");
  socket.ping();
  socket.send("persisted after");
  await arrived(order, 4);
  expect(order).toEqual([
    padding,
    "persisted before",
    "ping",
    "persisted after",
  ]);
});

it("corks a standalone ping and flushes its control frame in the same turn", async () => {
  const { socket, transport, client } = await connect();
  const ping = new Promise<Buffer>((resolve) => client.once("ping", resolve));
  socket.ping("probe");
  expect(transport.writableCorked).toBe(1);
  expect(String(await ping)).toBe("probe");
  expect(transport.writableCorked).toBe(0);
});
