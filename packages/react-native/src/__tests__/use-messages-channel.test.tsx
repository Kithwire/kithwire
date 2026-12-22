import React, { act } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { isEdited } from "@kithwire/chat-core";
import {
  createHeldClient,
  flush,
  makeMessage,
} from "@kithwire/chat-core/testing";
import { ChatProvider } from "../providers/ChatProvider";
import { useMessages } from "../hooks/useMessages";
import { useStreams } from "../hooks/useStreams";

let renderer: ReactTestRenderer | undefined;
beforeAll(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterAll(() => vi.unstubAllGlobals());
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
});

async function mount(fake = createHeldClient()) {
  let messages!: ReturnType<typeof useMessages>;
  let streams!: ReturnType<typeof useStreams>;
  function Probe({ channelId }: { channelId: string }) {
    messages = useMessages(channelId);
    streams = useStreams(channelId);
    return null;
  }
  const tree = (channelId: string) => (
    <ChatProvider client={fake.client} userId="u1">
      <Probe channelId={channelId} />
    </ChatProvider>
  );
  await act(async () => {
    renderer = create(tree("ch1"));
  });
  return {
    ...fake,
    messages: () => messages,
    streams: () => streams,
    switchTo: (channelId: string) =>
      act(async () => renderer!.update(tree(channelId))),
    settle: (run: () => void) =>
      act(async () => {
        run();
        await flush();
      }),
  };
}

describe("useMessages", () => {
  it("does not mark a send edited when its acknowledgement lands before message.new", async () => {
    const c = await mount();
    await c.settle(() => c.pages[0]!.resolve({ messages: [], hasMore: false }));
    await c.settle(() => {
      c.messages().sendMessage({ content: "hello" });
      c.sends[0]!.ack(7, "2026-10-03T00:00:10.000Z");
    });
    await c.settle(() =>
      c.client.emit("message", {
        ...c.sends[0]!.local,
        id: 7,
        createdAt: "2026-10-03T00:00:10.000Z",
        updatedAt: "2026-10-03T00:00:10.000Z",
        sendingStatus: "sent",
      }),
    );
    expect(c.messages().messages).toHaveLength(1);
    expect(isEdited(c.messages().messages[0]!)).toBe(false);
  });

  it("marks a live edit edited", async () => {
    const c = await mount();
    await c.settle(() =>
      c.pages[0]!.resolve({ messages: [makeMessage(5)], hasMore: false }),
    );
    await c.settle(() =>
      c.client.emit("messageUpdated", {
        id: 5,
        channelId: "ch1",
        content: "edited",
        metadata: {},
        updatedAt: "2026-10-03T00:05:00.000Z",
      }),
    );
    expect(isEdited(c.messages().messages[0]!)).toBe(true);
  });

  it("reports a failed first page as an error instead of an empty channel", async () => {
    const c = await mount();
    const failure = new Error("403 Forbidden");
    await c.settle(() => c.pages[0]!.reject(failure));
    expect(c.messages()).toMatchObject({
      status: "error",
      error: failure,
      loading: false,
      messages: [],
    });
  });

  it("never shows the previous channel's messages after a switch, even when the new history fails", async () => {
    const c = await mount();
    await c.settle(() =>
      c.pages[0]!.resolve({ messages: [makeMessage(10)], hasMore: true }),
    );
    const older = c.messages().loadMore();
    await c.switchTo("ch2");
    await c.settle(() => {
      c.pages[1]!.resolve({ messages: [makeMessage(9)], hasMore: false });
      c.pages[2]!.reject(new Error("offline"));
    });
    await older;
    expect(c.messages()).toMatchObject({ status: "error", messages: [] });
  });

  it("issues one older-page request for overlapping loadMore calls and records its failure", async () => {
    const c = await mount();
    await c.settle(() =>
      c.pages[0]!.resolve({ messages: [makeMessage(100)], hasMore: true }),
    );
    let first!: Promise<void>;
    await act(async () => {
      first = c.messages().loadMore();
      void c.messages().loadMore();
    });
    expect(c.pages).toHaveLength(2);
    expect(c.messages().loadingMore).toBe(true);
    await c.settle(() => c.pages[1]!.reject(new Error("offline")));
    await expect(first).resolves.toBeUndefined();
    expect(c.messages()).toMatchObject({ loadingMore: false, hasMore: true });
    expect(c.messages().error?.message).toBe("offline");
  });

  it("resends a failed message", async () => {
    const c = await mount();
    await c.settle(() => c.messages().sendMessage({ content: "retry me" }));
    await c.settle(() => c.sends[0]!.fail(new Error("timeout")));
    const failed = c.messages().messages[0]!;
    expect(failed.sendingStatus).toBe("failed");
    await c.settle(() => c.messages().resend(failed.clientMsgId));
    expect(c.sends[1]!.params.clientMsgId).toBe(failed.clientMsgId);
    expect(c.messages().messages[0]!.sendingStatus).toBe("pending");
  });
});

describe("useStreams", () => {
  it("clears placeholders whenever the socket is not connected", async () => {
    const c = await mount();
    const stream = { channelId: "ch1", streamId: "s1", senderId: "agent" };
    await c.settle(() =>
      c.client.emit("streamUpdated", {
        ...stream,
        kind: "text",
        text: "working",
      }),
    );
    await c.settle(() => c.client.emit("connectionState", "connecting"));
    expect(c.streams()).toEqual([]);
  });

  it("drops a placeholder the client expired", async () => {
    const c = await mount();
    const stream = { channelId: "ch1", streamId: "s1", senderId: "agent" };
    await c.settle(() =>
      c.client.emit("streamUpdated", {
        ...stream,
        kind: "text",
        text: "working",
      }),
    );
    expect(c.streams().map((m) => m.clientMsgId)).toEqual(["s1"]);
    await c.settle(() => c.client.emit("streamExpired", stream));
    expect(c.streams()).toEqual([]);
  });
});
