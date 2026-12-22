import { describe, expect, it } from "vitest";
import { InvalidPayloadError } from "../client/errors";
import { HttpClient } from "../client/http";
import {
  SYNC_RECOVERY_CLOSE_CODE,
  syncRecoveryReason,
} from "../protocol/sync-recovery";
import { WebSocketTransport } from "../transport/websocket-transport";
import { FakeSockets } from "./support/fake-sockets";
import { ManualTimers } from "./support/manual-timers";

describe("core hardening regressions", () => {
  it("constructs InvalidPayloadError safely for circular values and BigInts", () => {
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect(new InvalidPayloadError("metadata", circular).message).toContain(
      "Invalid metadata:",
    );
    expect(new InvalidPayloadError("id", 42n).message).toContain("42");
  });

  it("omits trailing ? when getMessages has no query parameters", async () => {
    const requested: string[] = [];
    const http = new HttpClient("https://chat.example.com", async () => "tok", {
      fetch: async (input: string | URL | Request) => {
        requested.push(String(input));
        return new Response(JSON.stringify({ messages: [], has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    await http.getMessages("c-1", {});
    expect(requested).toEqual([
      "https://chat.example.com/channels/c-1/messages",
    ]);
  });

  it("isolates throwing stateHandlers and recoveryHandlers in WebSocketTransport", () => {
    const sockets = new FakeSockets();
    const timers = new ManualTimers();
    const reported: unknown[] = [];
    const transport = new WebSocketTransport({
      createSocket: sockets.create,
      timers,
      reportError: (error: unknown) => reported.push(error),
    });

    const states: string[] = [];
    transport.onStateChange(() => {
      throw new Error("state listener boom");
    });
    transport.onStateChange((state) => states.push(state));

    const recovered: string[] = [];
    transport.onRecoveryHint(() => {
      throw new Error("recovery listener boom");
    });
    transport.onRecoveryHint((channel) => recovered.push(channel));

    const channelId = "11111111-1111-4111-8111-111111111111";
    transport.connect("wss://chat.example.com/ws", "token-1");
    const socket = sockets.latest();
    socket.open();
    socket.serverClose(SYNC_RECOVERY_CLOSE_CODE, syncRecoveryReason(channelId));

    expect(states).toContain("connecting");
    expect(states).toContain("connected");
    expect(recovered).toEqual([channelId]);
    expect(reported.length).toBeGreaterThanOrEqual(3);
  });
});
