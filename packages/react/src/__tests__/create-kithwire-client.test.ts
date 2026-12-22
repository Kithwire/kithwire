import { afterEach, describe, expect, it, vi } from "vitest";
import { createKithwireClient } from "../client/create-kithwire-client";

afterEach(() => vi.unstubAllGlobals());

/** Records the sockets the client opens; none of them ever answers. */
function recordSockets() {
  const opened: Array<{ url: string; protocols: unknown }> = [];
  class RecordingSocket {
    readyState = 0;
    constructor(url: string, protocols?: unknown) {
      opened.push({ url, protocols });
    }
    addEventListener() {}
    removeEventListener() {}
    send() {}
    close() {}
  }
  vi.stubGlobal("WebSocket", RecordingSocket);
  return opened;
}

describe("createKithwireClient (web)", () => {
  it("opens no socket until it is asked to connect, then the gateway root's", async () => {
    const opened = recordSockets();
    const client = createKithwireClient({
      url: "https://chat.example.com",
      getToken: () => "session-token",
    });
    expect(client.connectionState).toBe("disconnected");
    expect(opened).toEqual([]);
    client.connect("u1").catch(() => {});
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toEqual({
      url: "wss://chat.example.com/ws",
      protocols: ["kithwire", "kithwire-token.session-token"],
    });
    await client.disconnect();
  });

  it("reports a storage call that throws to the host's reportError", async () => {
    recordSockets();
    const failure = new Error("storage is full");
    const fail = () => {
      throw failure;
    };
    const reported: unknown[] = [];
    const client = createKithwireClient({
      url: "https://chat.example.com",
      getToken: () => "session-token",
      storage: {
        getItem: fail,
        setItem: fail,
        removeItem: fail,
        getAllKeys: fail,
      },
      deps: { reportError: (error) => reported.push(error) },
    });
    client.connect("u1").catch(() => {});
    await vi.waitFor(() => expect(reported).toContain(failure));
    await client.disconnect();
  });

  it("refuses a URL that is not the gateway root", () => {
    expect(() =>
      createKithwireClient({
        url: "https://chat.example.com/chat/v1",
        getToken: () => "t",
      }),
    ).toThrow('has the path "/chat/v1"');
  });
});
