import WebSocket from "ws";
import { afterEach } from "vitest";

type Frame = Record<string, unknown>;
const inboxes = new WeakMap<WebSocket, Frame[]>();
const clients = new Set<WebSocket>();

afterEach(() => {
  for (const ws of clients) ws.terminate();
  clients.clear();
});

export function createTestClient(
  url: string,
  token: string,
  queryToken = false,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      queryToken ? `${url}?token=${token}` : url,
      queryToken ? undefined : ["kithwire", `kithwire-token.${token}`],
    );
    clients.add(ws);
    const inbox: Frame[] = [];
    inboxes.set(ws, inbox);
    // Attach before open: server frames may precede the next awaited assertion.
    ws.on("message", (data) => {
      inbox.push(JSON.parse(data.toString()) as Frame);
      ws.emit("test-frame");
    });
    ws.on("open", () => resolve(ws));
    ws.on("error", reject);
  });
}

export function waitForMessage(
  ws: WebSocket,
  type?: string,
  timeoutMs = 5000,
): Promise<Frame> {
  return waitForFrame(
    ws,
    (frame) => !type || frame["type"] === type,
    `message${type ? ` of type ${type}` : ""}`,
    timeoutMs,
  );
}

// Takes the first frame in the inbox that matches, waiting for one to arrive.
export function waitForFrame(
  ws: WebSocket,
  matches: (frame: Frame) => boolean,
  what = "a matching frame",
  timeoutMs = 5000,
): Promise<Frame> {
  return new Promise((resolve, reject) => {
    const inbox = inboxes.get(ws);
    if (!inbox)
      return reject(new Error("Use createTestClient before waitForMessage"));
    const timer = setTimeout(() => {
      ws.off("test-frame", consume);
      reject(new Error(`Timeout waiting for ${what}`));
    }, timeoutMs);
    function consume() {
      const index = inbox!.findIndex(matches);
      if (index < 0) return;
      const [msg] = inbox!.splice(index, 1);
      clearTimeout(timer);
      ws.off("test-frame", consume);
      resolve(msg!);
    }
    ws.on("test-frame", consume);
    consume();
  });
}

export function sendFrame(ws: WebSocket, frame: Frame): void {
  ws.send(JSON.stringify(frame));
}

// The frames of a type already received and not yet taken by waitForMessage.
export function received(ws: WebSocket, type: string): Frame[] {
  return (inboxes.get(ws) ?? []).filter((frame) => frame["type"] === type);
}

// Sends a frame the gateway refuses as soon as it reads it, and waits for
// that refusal: whatever the gateway wrote to this socket before is in the
// inbox by then. Asserting that nothing arrived needs this instead of a timer.
export async function roundTrip(ws: WebSocket): Promise<void> {
  const ref = `round-trip-${crypto.randomUUID()}`;
  sendFrame(ws, { type: "round.trip", ref });
  await waitForFrame(
    ws,
    (frame) => frame["type"] === "error" && frame["ref"] === ref,
    "the round trip",
  );
}

// Takes every frame received and not yet taken, in arrival order.
export function takeAll(ws: WebSocket): Frame[] {
  return inboxes.get(ws)?.splice(0) ?? [];
}
