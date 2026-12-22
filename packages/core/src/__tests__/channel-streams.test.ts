import { describe, expect, it } from "vitest";
import { createChannelStreams } from "../collection/channel-streams";
import type { StreamUpdate } from "../types/stream";
import { createHeldClient, makeMessage } from "../testing";

const update: StreamUpdate = {
  channelId: "ch1",
  streamId: "s1",
  senderId: "agent",
  kind: "text",
  text: "working",
};

function open() {
  const fake = createHeldClient();
  const streams = createChannelStreams(
    fake.client,
    "ch1",
    () => "2026-10-03T00:00:05.000Z",
  );
  const stop = streams.subscribe(() => {});
  return {
    ...fake,
    streams,
    stop,
    ids: () => streams.getSnapshot().map((m) => m.clientMsgId),
  };
}

describe("createChannelStreams", () => {
  it("shows the channel's live placeholders until they end, expire or are confirmed", () => {
    const c = open();
    c.client.emit("streamUpdated", update);
    c.client.emit("streamUpdated", { ...update, streamId: "s2" });
    c.client.emit("streamUpdated", { ...update, streamId: "s3" });
    c.client.emit("streamUpdated", {
      ...update,
      channelId: "ch2",
      streamId: "elsewhere",
    });
    expect(c.ids()).toEqual(["s1", "s2", "s3"]);
    c.client.emit("streamEnded", {
      channelId: "ch1",
      streamId: "s1",
      senderId: "agent",
      status: "cancelled",
    });
    c.client.emit("streamExpired", {
      channelId: "ch1",
      streamId: "s2",
      senderId: "agent",
    });
    c.client.emit(
      "message",
      makeMessage(9, { clientMsgId: "s3", senderId: "agent" }),
    );
    expect(c.ids()).toEqual([]);
  });

  it("does not reopen a Stream for a snapshot that arrives after its final Message", () => {
    const c = open();
    c.client.emit("streamUpdated", update);
    c.client.emit(
      "message",
      makeMessage(9, { clientMsgId: "s1", senderId: "agent" }),
    );
    c.client.emit("streamUpdated", { ...update, text: "late" });
    expect(c.ids()).toEqual([]);
  });

  it("ignores a message from another sender reusing the stream id", () => {
    const c = open();
    c.client.emit("streamUpdated", update);
    c.client.emit(
      "message",
      makeMessage(9, { clientMsgId: "s1", senderId: "intruder" }),
    );
    expect(c.ids()).toEqual(["s1"]);
  });

  it("clears on every state other than connected and stops listening when unsubscribed", () => {
    const c = open();
    c.client.emit("streamUpdated", update);
    c.client.emit("connectionState", "connecting");
    expect(c.ids()).toEqual([]);
    c.stop();
    expect(
      c.client.subscribers("streamUpdated") +
        c.client.subscribers("streamExpired") +
        c.client.subscribers("connectionState"),
    ).toBe(0);
  });
});
