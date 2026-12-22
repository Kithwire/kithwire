import type { ClientFrame, ServerFrame } from "@kithwire/chat-core";
import WebSocket from "ws";

export type ConnectFailure =
  | { kind: "http"; status: number }
  | { kind: "close"; code: number }
  | { kind: "timeout" }
  | { kind: "network"; code: string };

export class ConnectError extends Error {
  constructor(readonly failure: ConnectFailure) {
    super(`WebSocket connect failed: ${JSON.stringify(failure)}`);
  }
}

/** The counter key a failure is reported under. */
export function failureKey(failure: ConnectFailure): string {
  switch (failure.kind) {
    case "http":
      return `http.${failure.status}`;
    case "close":
      return `close.${failure.code}`;
    case "network":
      return `network.${failure.code}`;
    default:
      return failure.kind;
  }
}

export interface SocketListener {
  onFrame(frame: ServerFrame): void;
  onUnparseable(): void;
  onClose(code: number, reason: string): void;
}

export interface KithwireSocket {
  send(frame: ClientFrame): void;
  close(): void;
  /** Drops the TCP connection without a close handshake, as a crashed client or network would. */
  terminate(): void;
}

function decode(data: WebSocket.RawData): ServerFrame | undefined {
  try {
    return JSON.parse(data.toString()) as ServerFrame;
  } catch {
    return undefined;
  }
}

/** Opens /ws with the SDK's subprotocols and resolves on `connection.established`. */
export function openKithwireSocket(
  url: string,
  token: string,
  timeoutMs: number,
  listener: SocketListener,
): Promise<KithwireSocket> {
  const ws = new WebSocket(url, ["kithwire", `kithwire-token.${token}`], {
    perMessageDeflate: false,
  });
  const socket: KithwireSocket = {
    send: (frame) => ws.send(JSON.stringify(frame)),
    close: () => ws.close(1000),
    terminate: () => ws.terminate(),
  };
  return new Promise((resolve, reject) => {
    let state: "connecting" | "open" | "failed" = "connecting";
    const fail = (failure: ConnectFailure) => {
      clearTimeout(timer);
      if (state !== "connecting") return;
      state = "failed";
      reject(new ConnectError(failure));
    };
    const timer = setTimeout(() => {
      fail({ kind: "timeout" });
      ws.terminate();
    }, timeoutMs);
    ws.on("unexpected-response", (request, response) => {
      fail({ kind: "http", status: response.statusCode ?? 0 });
      request.destroy();
    });
    ws.on("error", (error) =>
      fail({
        kind: "network",
        code: (error as NodeJS.ErrnoException).code ?? error.message,
      }),
    );
    ws.on("close", (code, reason) => {
      if (state === "open") listener.onClose(code, reason.toString());
      else fail({ kind: "close", code });
    });
    ws.on("message", (data) => {
      const frame = decode(data);
      if (!frame) return listener.onUnparseable();
      if (state === "connecting" && frame.type === "connection.established") {
        state = "open";
        clearTimeout(timer);
        resolve(socket);
        return;
      }
      listener.onFrame(frame);
    });
  });
}
