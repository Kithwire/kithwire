import { describe, expect, it } from "vitest";
import { createChannelSender } from "../collection/channel-sender";
import { createChannelMessages } from "../collection/channel-messages";
import { viewChannelMessages } from "../collection/channel-messages";
import { deferred, FakeChatClient, flush } from "../testing";
import type { Message, SendMessageParams } from "../types/message";

const clock = () => "2026-12-05T00:00:00Z";

function screen(client: FakeChatClient, channelId: string) {
  const channel = createChannelMessages(client, channelId, clock);
  const stop = channel.subscribe(() => {});
  const view = viewChannelMessages(channel, channel.getSnapshot());
  const outcomes: Array<Message | Error> = [];
  return { channel, view, outcomes, stop };
}

const sends = (client: FakeChatClient) =>
  client.sent.filter((s) => s.type === "message.send");

describe("createChannelSender", () => {
  it("drops a send whose onBeforeSendMessage answers after the identity ended", async () => {
    const client = new FakeChatClient("alice");
    const s = screen(client, "alice-room");
    const held = deferred<SendMessageParams>();
    const sender = createChannelSender(client, s.view, () => ({
      onBeforeSendMessage: () => held.promise,
      onMessageSent: (m) => s.outcomes.push(m),
      onSendFailed: (e) => s.outcomes.push(e),
    }));
    sender.send({ content: "alice's secret" });
    client.userId = "bob";
    client.emit("identityReset", "switched");
    held.resolve({ content: "alice's secret" });
    await flush();
    expect(sends(client)).toEqual([]);
    expect(s.outcomes).toEqual([]);
  });

  it("drops a send whose onBeforeSendMessage answers after the screen closed", async () => {
    const client = new FakeChatClient("alice");
    const s = screen(client, "first-room");
    const held = deferred<SendMessageParams>();
    const sender = createChannelSender(client, s.view, () => ({
      onBeforeSendMessage: () => held.promise,
    }));
    sender.send({ content: "for the first room" });
    sender.close();
    held.resolve({ content: "for the first room" });
    await flush();
    expect(sends(client)).toEqual([]);
  });

  it("sends nothing from a saved send or resend called after the screen closed", async () => {
    const client = new FakeChatClient("alice");
    const s = screen(client, "first-room");
    const sender = createChannelSender(client, s.view, () => ({}));
    const { send, resend } = sender;
    sender.close();
    send({ content: "for the first room" });
    resend("some-client-msg-id");
    await flush();
    expect(sends(client)).toEqual([]);
  });

  it("drops a prepare started before close even when the sender is activated again", async () => {
    const client = new FakeChatClient("alice");
    const s = screen(client, "room");
    const held = deferred<SendMessageParams>();
    const sender = createChannelSender(client, s.view, () => ({
      onBeforeSendMessage: () => held.promise,
    }));
    sender.send({ content: "started before close" });
    sender.close();
    sender.activate();
    held.resolve({ content: "started before close" });
    await flush();
    expect(sends(client)).toEqual([]);
    sender.send({ content: "after activation" });
    await flush();
    expect(sends(client)).toHaveLength(1);
  });

  it("sends what onBeforeSendMessage answers while the scope lasts", async () => {
    const client = new FakeChatClient("alice");
    const s = screen(client, "room");
    const sender = createChannelSender(client, s.view, () => ({
      onBeforeSendMessage: async (p) => ({ ...p, metadata: { tag: 1 } }),
      onMessageSent: (m) => s.outcomes.push(m),
    }));
    sender.send({ content: "hi" });
    await flush();
    expect(sends(client)).toMatchObject([
      { channelId: "room", params: { content: "hi", metadata: { tag: 1 } } },
    ]);
    expect(s.outcomes).toHaveLength(1);
  });

  it("reports a retry's success after a failure through the same callbacks", async () => {
    const client = new FakeChatClient("alice");
    let fail = true;
    client.answerSend = async (local) => {
      if (fail) throw new Error("timed out");
      return { ...local, id: 9, sendingStatus: "sent" };
    };
    const s = screen(client, "room");
    const sender = createChannelSender(client, s.view, () => ({
      onMessageSent: (m) => s.outcomes.push(m),
      onSendFailed: (e) => s.outcomes.push(e),
    }));
    sender.send({ content: "hi", clientMsgId: "c1" });
    await flush();
    fail = false;
    sender.resend("c1");
    await flush();
    expect(s.outcomes).toMatchObject([
      { message: "timed out" },
      { id: 9, clientMsgId: "c1" },
    ]);
  });
});

describe("createChannelSender scope", () => {
  it("sends again once activated after a close, as a remounted screen", async () => {
    const client = new FakeChatClient("alice");
    const s = screen(client, "room");
    const sender = createChannelSender(client, s.view, () => ({}));
    const close = sender.activate();
    close();
    sender.activate();
    sender.send({ content: "after remount" });
    await flush();
    expect(sends(client)).toHaveLength(1);
  });
});
