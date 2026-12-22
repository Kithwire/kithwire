import { describe, expect, it } from "vitest";
import {
  createReadMarker,
  followReadMarker,
  newestReadableId,
  readByOthersUpTo,
} from "../channel/read-state";
import { FakeChatClient, makeMessage } from "../testing";

describe("readByOthersUpTo", () => {
  it("is the furthest any other participant has read", () => {
    const receipts = new Map([
      ["me", 90],
      ["bob", 12],
      ["carol", 40],
    ]);
    expect(readByOthersUpTo(receipts, "me")).toBe(40);
  });

  it("is 0 while only the signed-in user has read anything", () => {
    expect(readByOthersUpTo(new Map([["me", 90]]), "me")).toBe(0);
    expect(readByOthersUpTo(new Map(), "me")).toBe(0);
  });
});

describe("newestReadableId", () => {
  it("is the newest stored message from someone else", () => {
    const messages = [
      makeMessage(4, { senderId: "bob" }),
      makeMessage(9, { senderId: "bob" }),
      makeMessage(11, { senderId: "me" }),
      makeMessage(0, { senderId: "bob", clientMsgId: "stream-1" }),
    ];
    expect(newestReadableId(messages, "me")).toBe(9);
  });

  it("is undefined while there is nothing from anyone else", () => {
    expect(newestReadableId([], "me")).toBeUndefined();
    expect(
      newestReadableId(
        [makeMessage(3, { senderId: "me" }), makeMessage(0, {})],
        "me",
      ),
    ).toBeUndefined();
  });
});

describe("newestReadableId and visibility", () => {
  it("skips a message whose visible_to leaves the user out", () => {
    const hidden = makeMessage(12, {
      senderId: "bob",
      metadata: { visible_to: ["carol"] },
    });
    expect(newestReadableId([hidden], "me")).toBeUndefined();
    expect(
      newestReadableId([makeMessage(4, { senderId: "bob" }), hidden], "me"),
    ).toBe(4);
  });
});

describe("createReadMarker", () => {
  const from = (id: number) => makeMessage(id, { senderId: "bob" });

  it("marks the newest row on screen while attending, once and never backwards", () => {
    const marks: number[] = [];
    const marker = createReadMarker("me", (id) => marks.push(id));
    marker.viewing([from(3), from(5)]);
    marker.viewing([from(3), from(5)]);
    marker.viewing([from(2)]);
    marker.viewing([from(5), from(8)]);
    expect(marks).toEqual([5, 8]);
  });

  it("marks nothing while the user is away, and catches up on return", () => {
    const marks: number[] = [];
    const marker = createReadMarker("me", (id) => marks.push(id), false);
    marker.viewing([from(7)]);
    expect(marks).toEqual([]);
    marker.attending(true);
    expect(marks).toEqual([7]);
    marker.attending(false);
    marker.viewing([from(9)]);
    expect(marks).toEqual([7]);
  });

  it("marks nothing for an empty or filtered screen", () => {
    const marks: number[] = [];
    const marker = createReadMarker("me", (id) => marks.push(id));
    marker.viewing([]);
    marker.viewing([
      makeMessage(4, { senderId: "bob", metadata: { visible_to: ["carol"] } }),
      makeMessage(6, { senderId: "me" }),
    ]);
    expect(marks).toEqual([]);
  });
});

describe("createReadMarker when automatic reads are turned off", () => {
  const from = (id: number) => makeMessage(id, { senderId: "bob" });

  it("forgets rows seen while away once disabled, and marks nothing on return", () => {
    const marks: number[] = [];
    const marker = createReadMarker("me", (id) => marks.push(id), false);
    marker.viewing([from(4)]);
    marker.enabled(false);
    marker.attending(true);
    expect(marks).toEqual([]);
    marker.enabled(true);
    expect(marks).toEqual([]);
    marker.viewing([from(4)]);
    expect(marks).toEqual([4]);
  });
});

describe("followReadMarker", () => {
  const from = (id: number) => makeMessage(id, { senderId: "bob" });

  it("tries a refused read again after the connection recovers, once per recovery", () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    const marks: number[] = [];
    const marker = createReadMarker("me", (id) => marks.push(id));
    const stop = followReadMarker(client, "ch1", "me", marker);
    marker.viewing([from(4)]);
    marker.viewing([from(4)]);
    expect(marks).toEqual([4]);
    client.emit("connectionState", "reconnecting");
    client.emit("connectionState", "connected");
    expect(marks).toEqual([4, 4]);
    marker.viewing([from(4)]);
    expect(marks).toEqual([4, 4]);
    stop();
  });

  it("tries again after the channel's capabilities change", () => {
    const client = new FakeChatClient("me");
    const marks: number[] = [];
    const marker = createReadMarker("me", (id) => marks.push(id));
    const stop = followReadMarker(client, "ch1", "me", marker);
    marker.viewing([from(4)]);
    client.emit("capabilities", "ch1", []);
    expect(marks).toEqual([4, 4]);
    stop();
  });

  it("does not try a committed read again", () => {
    const client = new FakeChatClient("me");
    client.emit("connectionState", "connected");
    const marks: number[] = [];
    const marker = createReadMarker("me", (id) => marks.push(id));
    const stop = followReadMarker(client, "ch1", "me", marker);
    marker.viewing([from(4)]);
    client.emit("read", "ch1", "me", 4);
    client.emit("connectionState", "reconnecting");
    client.emit("connectionState", "connected");
    client.emit("capabilities", "ch1", []);
    expect(marks).toEqual([4]);
    stop();
  });
});
