import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AuthError } from "../client/auth-error";
import {
  CONNECTION_EVENTS,
  nextConnectionState,
} from "../client/connection-state";
import { flush, fuzzParameters, fuzzTimeout } from "../testing";
import type { ConnectionState } from "../transport/types";
import { WebSocketTransport } from "../transport/websocket-transport";
import { FakeSockets } from "./support/fake-sockets";
import { ManualTimers } from "./support/manual-timers";

type Action =
  | "connect"
  | "connectWithoutRefresh"
  | "disconnect"
  | "open"
  | "established"
  | "drop"
  | "syncHint"
  | "reject"
  | "tick"
  | "tokenIssued"
  | "tokenDenied"
  | "tokenUnavailable";

const ACTIONS: Action[] = [
  "connect",
  "connectWithoutRefresh",
  "disconnect",
  "open",
  "established",
  "drop",
  "syncHint",
  "reject",
  "tick",
  "tokenIssued",
  "tokenDenied",
  "tokenUnavailable",
];

/** Whether some event of the table leads from `from` to `to`. */
const isTransition = (from: ConnectionState, to: ConnectionState) =>
  from !== to &&
  CONNECTION_EVENTS.some((event) => nextConnectionState(from, event) === to);

async function run(actions: Action[]) {
  const sockets = new FakeSockets();
  const timers = new ManualTimers();
  const transport = new WebSocketTransport({
    createSocket: sockets.create,
    timers,
  });
  const states: ConnectionState[] = [transport.state];
  transport.onStateChange((state) => states.push(state));
  const tokens: Array<{
    resolve: (token: string) => void;
    reject: (error: Error) => void;
  }> = [];
  const provider = () =>
    new Promise<string>((resolve, reject) => tokens.push({ resolve, reject }));
  const latest = () => sockets.all.at(-1);
  for (const action of actions) {
    switch (action) {
      case "connect":
        transport.connect("ws://gw/ws", "token", provider);
        break;
      case "connectWithoutRefresh":
        transport.connect("ws://gw/ws", "token");
        break;
      case "disconnect":
        transport.disconnect();
        break;
      case "open":
        latest()?.open();
        break;
      case "established":
        latest()?.established();
        break;
      case "drop":
        latest()?.drop();
        break;
      case "syncHint":
        latest()?.serverClose(
          1011,
          "sync:11111111-1111-4111-8111-111111111111",
        );
        break;
      case "reject":
        latest()?.reject();
        break;
      case "tick":
        timers.advance(30_000);
        break;
      case "tokenIssued":
        tokens.shift()?.resolve("fresh");
        break;
      case "tokenDenied":
        tokens.shift()?.reject(new AuthError());
        break;
      case "tokenUnavailable":
        tokens.shift()?.reject(new TypeError("offline"));
        break;
    }
    await flush();
  }
  return { states, transport };
}

describe("WebSocketTransport state changes", () => {
  it(
    "only ever moves along the connection state table",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.constantFrom(...ACTIONS), { maxLength: 30 }),
          async (actions) => {
            const { states, transport } = await run(actions);
            for (let index = 1; index < states.length; index++)
              expect(
                isTransition(states[index - 1]!, states[index]!),
                `${states[index - 1]} → ${states[index]} after ${actions.join(", ")}`,
              ).toBe(true);
            expect(states.at(-1)).toBe(transport.state);
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  // The old transport reported a failed first connect as disconnected and
  // then reconnecting, a pair no event of the table produces.
  it("reports a failed first connect as reconnecting at once", async () => {
    const { states } = await run(["connectWithoutRefresh", "drop"]);
    expect(states).toEqual(["disconnected", "connecting", "reconnecting"]);
  });
});
