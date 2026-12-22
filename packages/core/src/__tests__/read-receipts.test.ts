import { describe, expect, it } from "vitest";
import { trackReadReceipts } from "../channel/read-receipts";
import { FakeChatClient, flush } from "../testing";

describe("trackReadReceipts", () => {
  it("shows a read a peer made while the connection was away, once it returns", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    let stored = [{ userId: "bob", lastReadMsgId: 3 }];
    client.answerReadReceipts = async () => stored;
    const seen: Array<Record<string, number>> = [];
    trackReadReceipts(client, "ch1", {
      onReceipts: (r) => seen.push(Object.fromEntries(r)),
      onError: () => {},
    });
    await flush();
    client.emit("connectionState", "reconnecting");
    stored = [{ userId: "bob", lastReadMsgId: 8 }];
    client.emit("connectionState", "connected");
    await flush();
    expect(seen).toEqual([{ bob: 3 }, { bob: 8 }]);
  });

  it("retries a failed load when the connection returns, and never moves a pointer back", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    let fail = true;
    client.answerReadReceipts = async () => {
      if (fail) throw new Error("offline");
      return [{ userId: "bob", lastReadMsgId: 2 }];
    };
    const seen: Array<Record<string, number> | string> = [];
    trackReadReceipts(client, "ch1", {
      onReceipts: (r) => seen.push(Object.fromEntries(r)),
      onError: (e) => seen.push(e.message),
    });
    await flush();
    client.emit("read", "ch1", "bob", 5);
    fail = false;
    client.emit("connectionState", "disconnected");
    client.emit("connectionState", "connected");
    await flush();
    expect(seen).toEqual(["offline", { bob: 5 }, { bob: 5 }]);
  });

  it("loads the stored receipts again on the first return to connected when it started while reconnecting", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "reconnecting");
    let stored = [{ userId: "bob", lastReadMsgId: 3 }];
    client.answerReadReceipts = async () => stored;
    const seen: Array<Record<string, number>> = [];
    trackReadReceipts(client, "ch1", {
      onReceipts: (r) => seen.push(Object.fromEntries(r)),
      onError: () => {},
    });
    await flush();
    stored = [{ userId: "bob", lastReadMsgId: 8 }];
    client.emit("connectionState", "connected");
    await flush();
    expect(seen.at(-1)).toEqual({ bob: 8 });
  });

  it("reports a successful retry even when it moves no pointer, so a previous error clears", async () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    let fail = true;
    client.answerReadReceipts = async () => {
      if (fail) throw new Error("offline");
      return [];
    };
    let error: string | null = null;
    trackReadReceipts(client, "ch1", {
      onReceipts: () => {
        error = null;
      },
      onError: (e) => {
        error = e.message;
      },
    });
    await flush();
    expect(error).toBe("offline");
    fail = false;
    client.emit("connectionState", "disconnected");
    client.emit("connectionState", "connected");
    await flush();
    expect(error).toBeNull();
  });
});
