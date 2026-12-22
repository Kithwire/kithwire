export interface SocketEvents {
  onOpen(): void;
  onMessage(data: unknown): void;
  onClose(code: number, reason: string): void;
}

/** The part of a WebSocket the transport uses; `attach` replaces earlier listeners. */
export interface TransportSocket {
  attach(events: SocketEvents): void;
  detach(): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type SocketFactory = (
  url: string,
  protocols: string[],
) => TransportSocket;

export function fromWebSocket(ws: WebSocket): TransportSocket {
  return {
    attach(events) {
      ws.onopen = () => events.onOpen();
      ws.onmessage = (event) => events.onMessage(event.data);
      ws.onclose = (event) => events.onClose(event.code, event.reason);
      // An error is always followed by a close event, which carries the outcome.
      ws.onerror = () => {};
    },
    detach() {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
    },
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
  };
}

/** Uses the global `WebSocket` of browsers and React Native, looked up per socket. */
export const createWebSocket: SocketFactory = (url, protocols) =>
  fromWebSocket(new WebSocket(url, protocols));
