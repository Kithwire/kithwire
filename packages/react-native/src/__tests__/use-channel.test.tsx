import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create, type ReactTestRenderer } from "react-test-renderer";
import type { Channel, Participant } from "@kithwire/chat-core";
import {
  deferred,
  FakeChatClient,
  makeMessage,
} from "@kithwire/chat-core/testing";
import { ChatProvider as Provider } from "../providers/ChatProvider";
import { useChannel } from "../hooks/useChannel";

function participant(userId: string, role = "member"): Participant {
  return {
    userId,
    role,
    metadata: { agent: true, displayName: userId },
    joinedAt: "2026-10-03T00:00:00Z",
    isOnline: true,
    isAgent: true,
  };
}

function channel(participants = [participant("alice")], id = "ch1"): Channel {
  return {
    id,
    type: "group",
    status: "active",
    participants,
    metadata: { title: id },
    createdAt: "2026-10-03T00:00:00Z",
    updatedAt: "2026-10-03T00:00:00Z",
    unreadCount: 0,
    myCapabilities: ["channel.read"],
  };
}

/** A client that answers getChannel with `replies` in order, then `fallback`. */
function fixture(fallback = channel(), replies: Promise<Channel>[] = []) {
  const client = new FakeChatClient("alice");
  client.answerGetChannel = () => replies.shift() ?? Promise.resolve(fallback);
  let current!: ReturnType<typeof useChannel>;
  function Probe({ id }: { id: string }) {
    current = useChannel(id);
    return null;
  }
  const tree = (id = "ch1") => (
    <Provider client={client} userId="alice">
      <Probe id={id} />
    </Provider>
  );
  return {
    client,
    tree,
    current: () => current,
    channelLoads: () =>
      client.sent.filter((sent) => sent.type === "get.channel").length,
  };
}

let renderer: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await act(async () => {
    renderer?.unmount();
    renderer = undefined;
  });
  vi.unstubAllGlobals();
});
async function mount(f: ReturnType<typeof fixture>) {
  await act(async () => {
    renderer = create(f.tree());
    await Promise.resolve();
  });
}

describe("useChannel reconciles participant state", () => {
  it("upserts joins and current roles, preserves known metadata, removes leaves and ignores other channels", async () => {
    const alice = participant("alice");
    const f = fixture(channel([alice]));
    await mount(f);
    await act(async () => {
      f.client.emit("participantJoined", "ch1", {
        ...alice,
        role: "admin",
        metadata: {},
        isAgent: false,
      });
      f.client.emit("participantUpdated", "ch1", "alice", "readonly");
      f.client.emit("participantJoined", "ch1", participant("bob"));
      f.client.emit("participantJoined", "ch1", participant("bob", "admin"));
      f.client.emit("participantLeft", "ch2", "alice");
      f.client.emit("participantUpdated", "ch2", "alice", "admin");
    });
    expect(f.current().channel?.participants).toEqual([
      { ...alice, role: "readonly" },
      participant("bob", "admin"),
    ]);
    await act(async () => {
      f.client.emit("participantLeft", "ch1", "alice");
    });
    expect(f.current().channel?.participants).toEqual([
      participant("bob", "admin"),
    ]);
    expect(f.channelLoads()).toBe(1);
  });

  it("fetches missing updated rows once and protects newer roles and leaves while the fetch is pending", async () => {
    const alice = participant("alice");
    const bob = participant("bob");
    const fresh = deferred<Channel>();
    const f = fixture(channel([alice]));
    await mount(f);
    f.client.answerGetChannel = () => fresh.promise;
    await act(async () => {
      f.client.emit("participantUpdated", "ch1", "bob", "member", {
        ...bob,
        role: "member",
      });
      f.client.emit("participantUpdated", "ch1", "bob", "admin", {
        ...bob,
        role: "admin",
      });
      f.client.emit("participantLeft", "ch1", "alice");
    });
    expect(f.channelLoads()).toBe(2);
    expect(f.current().channel?.participants).toEqual([]);
    await act(async () => {
      fresh.resolve(channel([alice, bob]));
      await Promise.resolve();
    });
    expect(f.current().channel?.participants).toEqual([
      { ...bob, role: "admin" },
    ]);
    expect(f.channelLoads()).toBe(2);
  });

  it("replays coalesced joins, updates, leaves and capabilities over a delayed initial snapshot", async () => {
    const alice = participant("alice");
    const bob = participant("bob");
    const charlie = participant("charlie");
    const initial = deferred<Channel>();
    const f = fixture(channel(), [initial.promise]);
    await mount(f);
    await act(async () => {
      f.client.emit("participantJoined", "ch1", charlie);
      f.client.emit("participantUpdated", "ch1", "bob", "admin", {
        ...bob,
        role: "admin",
      });
      f.client.emit("participantLeft", "ch1", "alice");
      f.client.emit("capabilities", "ch1", ["channel.read", "message.send"]);
      initial.resolve(channel([alice, bob]));
      await Promise.resolve();
    });
    expect(f.current().channel?.participants).toEqual([
      { ...bob, role: "admin" },
      charlie,
    ]);
    expect(f.current().channel?.myCapabilities).toEqual([
      "channel.read",
      "message.send",
    ]);
    expect(f.current().loading).toBe(false);
    expect(f.channelLoads()).toBe(1);
  });

  it("hydrates an update coalesced before initial history without fabricating participant details", async () => {
    const alice = participant("alice");
    const bob = participant("bob");
    const initial = deferred<Channel>();
    const fresh = deferred<Channel>();
    const f = fixture(channel(), [initial.promise, fresh.promise]);
    await mount(f);
    await act(async () => {
      f.client.emit("participantUpdated", "ch1", "bob", "member", {
        ...bob,
        role: "member",
      });
      f.client.emit("participantUpdated", "ch1", "bob", "admin", {
        ...bob,
        role: "admin",
      });
      initial.resolve(channel([alice]));
      await Promise.resolve();
    });
    expect(f.channelLoads()).toBe(2);
    expect(f.current().channel?.participants).toEqual([alice]);
    await act(async () => {
      f.client.emit("participantUpdated", "ch1", "bob", "moderator", {
        ...bob,
        role: "moderator",
      });
      f.client.emit("participantLeft", "ch1", "alice");
      fresh.resolve(channel([alice, bob]));
      await Promise.resolve();
    });
    expect(f.current().channel?.participants).toEqual([
      { ...bob, role: "moderator" },
    ]);
    expect(f.channelLoads()).toBe(2);
  });

  it("rejects old-channel responses and unsubscribes every listener", async () => {
    const first = deferred<Channel>();
    const second = deferred<Channel>();
    const f = fixture(channel(), [first.promise, second.promise]);
    await mount(f);
    await act(async () => {
      renderer!.update(f.tree("ch2"));
    });
    await act(async () => {
      f.client.emit("participantJoined", "ch1", participant("old"));
      first.resolve(channel([participant("old")]));
      await Promise.resolve();
    });
    expect(f.current().channel).toBeNull();
    await act(async () => {
      second.resolve(channel([participant("new")], "ch2"));
      await Promise.resolve();
    });
    expect(f.current().channel?.id).toBe("ch2");
    expect(f.current().channel?.participants).toEqual([participant("new")]);
    await act(async () => {
      renderer!.unmount();
      renderer = undefined;
    });
    expect(
      (
        [
          "participantJoined",
          "participantLeft",
          "participantUpdated",
          "capabilities",
          "message",
          "read",
        ] as const
      ).map((event) => f.client.subscribers(event)),
    ).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe("useChannel keeps activity current", () => {
  it("moves the last message and counts each of others' messages as unread, in any order", async () => {
    const f = fixture();
    await mount(f);
    await act(async () => {
      f.client.emit("message", makeMessage(5, { senderId: "bob" }));
      f.client.emit("message", makeMessage(6, { senderId: "alice" }));
      f.client.emit("message", makeMessage(4, { senderId: "bob" }));
      f.client.emit("message", makeMessage(9, { channelId: "ch2" }));
    });
    expect(f.current().channel?.lastMessage?.id).toBe(6);
    expect(f.current().channel?.unreadCount).toBe(2);
  });

  it("drops the unread count when the user's read covers the last message, without a reload", async () => {
    const f = fixture();
    await mount(f);
    await act(async () => {
      f.client.emit("message", makeMessage(5, { senderId: "bob" }));
    });
    expect(f.current().channel?.unreadCount).toBe(1);
    await act(async () => {
      f.client.emit("read", "ch1", "bob", 5);
    });
    expect(f.channelLoads()).toBe(1);
    await act(async () => {
      f.client.emit("read", "ch1", "alice", 5);
      await Promise.resolve();
    });
    expect(f.channelLoads()).toBe(1);
    expect(f.current().channel?.unreadCount).toBe(0);
  });
});

describe("AgentBadge", () => {
  it("names an Agent with the host's string", async () => {
    const { AgentBadge } = await import("../components/AgentBadge");
    const { LocalizationProvider } = await import("../localization/provider");
    const { visibleTexts } = await import("./helpers/queries");
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(
        <LocalizationProvider strings={{ AGENT_BADGE: "Assistant" }}>
          <AgentBadge />
        </LocalizationProvider>,
      );
    });
    expect(visibleTexts(tree.root)).toEqual(["Assistant"]);
  });
});
