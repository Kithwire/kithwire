import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KithwireChatProvider as ChatProvider } from "../providers/KithwireChatProvider";
import { useKithwireChat } from "../hooks/useKithwireChat";
import { useConnectionState as useConnection } from "../hooks/useConnectionState";
import { FakeChatClient } from "@kithwire/chat-core/testing";

let renderer: ReactTestRenderer | undefined;
let seen: ReturnType<typeof useKithwireChat> | undefined;
let seenState: string | undefined;

function Probe() {
  seen = useKithwireChat();
  seenState = useConnection();
  return null;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  seen = undefined;
});

function mount(client: FakeChatClient, connectMs: number) {
  return (
    <ChatProvider
      client={client}
      userId="u1"
      timeouts={{ connectMs }}
      cache={{ maxChannels: 10 }}
    >
      <Probe />
    </ChatProvider>
  );
}

describe("KithwireChatProvider", () => {
  it("keeps one connection when the host re-renders with equal inline options", async () => {
    const client = new FakeChatClient();
    await act(async () => {
      renderer = create(mount(client, 5_000));
    });
    await act(async () => {
      renderer?.update(mount(client, 5_000));
    });
    await act(async () => {
      renderer?.update(mount(client, 5_000));
    });
    expect(client.sent).toEqual([
      {
        type: "configure",
        options: { timeouts: { connectMs: 5_000 }, cache: { maxChannels: 10 } },
      },
      { type: "connect", userId: "u1" },
    ]);
  });

  it("reconfigures without reconnecting when an option value changes", async () => {
    const client = new FakeChatClient();
    await act(async () => {
      renderer = create(mount(client, 5_000));
    });
    await act(async () => {
      renderer?.update(mount(client, 8_000));
    });
    expect(client.sent.map((sent) => sent.type)).toEqual([
      "configure",
      "connect",
      "configure",
    ]);
  });

  it("reports a failed connect instead of swallowing it", async () => {
    const client = new FakeChatClient();
    client.answerConnect = () => Promise.reject(new Error("token rejected"));
    await act(async () => {
      renderer = create(mount(client, 5_000));
    });
    expect(seen?.connectionError?.message).toBe("token rejected");
    await act(async () => {
      client.emit("connectionState", "connected");
    });
    expect(seen?.connectionError).toBeNull();
    expect(seenState).toBe("connected");
  });

  it("disconnects when unmounted", async () => {
    const client = new FakeChatClient();
    await act(async () => {
      renderer = create(mount(client, 5_000));
    });
    act(() => renderer?.unmount());
    renderer = undefined;
    expect(client.sent.at(-1)).toEqual({ type: "disconnect" });
    expect(client.subscribers("connectionState")).toBe(0);
  });
});
