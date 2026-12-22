import net from "node:net";
import type { TestGateway } from "./gateway";
import { generateTestJWT } from "./jwt";

export interface RawFrame {
  readonly fin?: boolean;
  // The three RSV bits, 0–7.
  readonly rsv?: number;
  readonly opcode: number;
  readonly payload: Buffer;
  // Clients must mask; false sends the payload as is.
  readonly masked?: boolean;
}

const MASK = Buffer.from([0x12, 0x34, 0x56, 0x78]);

// One WebSocket frame as RFC 6455 lays it out, whatever it says.
export function encodeRawFrame({
  fin = true,
  rsv = 0,
  opcode,
  payload,
  masked = true,
}: RawFrame): Buffer {
  const first = (fin ? 0x80 : 0) | ((rsv & 7) << 4) | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0;
  const length =
    payload.length < 126
      ? Buffer.from([maskBit | payload.length])
      : payload.length < 65536
        ? Buffer.from([
            maskBit | 126,
            payload.length >> 8,
            payload.length & 0xff,
          ])
        : Buffer.concat([
            Buffer.from([maskBit | 127]),
            (() => {
              const size = Buffer.alloc(8);
              size.writeBigUInt64BE(BigInt(payload.length));
              return size;
            })(),
          ]);
  const body = masked
    ? Buffer.from(payload.map((byte, i) => byte ^ MASK[i % 4]!))
    : payload;
  return Buffer.concat([
    Buffer.from([first]),
    length,
    masked ? MASK : Buffer.alloc(0),
    body,
  ]);
}

// A client that speaks just enough WebSocket to connect and then does exactly
// what a test tells it to, which `ws` clients cannot: it answers no close frame
// and can send invalid frames. Resolves once the connection is established,
// or right after the upgrade request is written when `established` is false.
export async function connectRaw(
  gateway: TestGateway,
  userId: string,
  { established = true }: { established?: boolean } = {},
) {
  const socket = net.connect(
    Number(new URL(gateway.httpUrl).port),
    "127.0.0.1",
  );
  socket.on("error", () => {});
  let received = Buffer.alloc(0);
  const checks = new Set<() => void>();
  socket.on("data", (chunk) => {
    received = Buffer.concat([received, chunk]);
    for (const check of checks) check();
  });
  const closed = new Promise<void>((resolve) => socket.once("close", resolve));
  const waitFor = (bytes: Buffer) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (!received.includes(bytes)) return;
        checks.delete(check);
        resolve();
      };
      checks.add(check);
      check();
    });
  const ready = waitFor(Buffer.from("connection.established"));
  socket.write(
    [
      "GET /ws HTTP/1.1",
      "Host: localhost",
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Version: 13",
      `Sec-WebSocket-Protocol: kithwire, kithwire-token.${await generateTestJWT(userId)}`,
      "",
      "",
    ].join("\r\n"),
  );
  if (established) await ready;
  return { socket, waitFor, closed, received: () => received };
}
