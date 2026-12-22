import {
  ErrorCodes,
  type Message,
  type PendingMessage,
  ProtocolError,
  type SendMessageParams,
  TimeoutError,
} from "@kithwire/chat-core";
import { describe, expect, it } from "vitest";
import {
  MessageSender,
  type SendRetryOptions,
  UndeliveredMessageError,
} from "../message-sender";
import { AGENT_ID, makeMsg } from "./helpers";

const rateLimited = () =>
  new ProtocolError(ErrorCodes.RATE_LIMIT_EXCEEDED, "Rate limit exceeded");
const unacknowledged = () =>
  new TimeoutError("message", "Message send timed out");

/** A clock whose timers fire only when the test says so. */
class ManualClock {
  /** How long each fired timer had been set for, in firing order. */
  readonly waits: number[] = [];
  private time = 0;
  private timers: Array<{ at: number; ms: number; run: () => void }> = [];

  readonly now = (): number => this.time;

  readonly schedule = (run: () => void, ms: number): (() => void) => {
    const timer = { at: this.time + ms, ms, run };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((pending) => pending !== timer);
    };
  };

  get pending(): number {
    return this.timers.length;
  }

  /** Fires the earliest pending timer, moving time to it; false when none is pending. */
  fireNext(): boolean {
    const [next] = [...this.timers].sort((a, b) => a.at - b.at);
    if (next === undefined) return false;
    this.timers = this.timers.filter((pending) => pending !== next);
    this.time = next.at;
    this.waits.push(next.ms);
    next.run();
    return true;
  }
}

const flush = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

/** Fires timers until `call` settles or none is left, then answers like `call`. */
async function settle<T>(clock: ManualClock, call: Promise<T>): Promise<T> {
  let settled = false;
  const done = () => {
    settled = true;
  };
  call.then(done, done);
  await flush();
  while (!settled && clock.fireNext()) await flush();
  return call;
}

/** A client whose sends answer from a script; an exhausted script accepts. */
function scriptedClient() {
  const attempts: Array<{ channelId: string; clientMsgId?: string }> = [];
  const script: Array<Error | "accept"> = [];
  let nextId = 1;
  const client = {
    sendMessage(channelId: string, params: SendMessageParams): PendingMessage {
      attempts.push({ channelId, clientMsgId: params.clientMsgId });
      const outcome = script.shift() ?? "accept";
      const message: Message = makeMsg({
        id: nextId,
        channelId,
        senderId: AGENT_ID,
        content: params.content,
        clientMsgId: params.clientMsgId ?? "",
      });
      if (outcome === "accept") nextId++;
      return {
        localMessage: message,
        promise:
          outcome === "accept"
            ? Promise.resolve(message)
            : Promise.reject(outcome),
      };
    },
  };
  return { client, attempts, script };
}

function setup(options: SendRetryOptions = {}) {
  const clock = new ManualClock();
  const { client, attempts, script } = scriptedClient();
  const sender = new MessageSender(client, {
    now: clock.now,
    schedule: clock.schedule,
    random: () => 0.5,
    ...options,
  });
  return { clock, sender, attempts, script };
}

const failure = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => {
      throw new Error("The send was delivered");
    },
    (error: unknown) => error,
  );

describe("MessageSender", () => {
  it("delivers an accepted Message at once, without waiting", async () => {
    const { clock, sender, attempts } = setup();

    const sent = await sender.send("ch-a", { content: "hello" });

    expect(sent.content).toBe("hello");
    expect(attempts).toHaveLength(1);
    expect(clock.pending).toBe(0);
  });

  it("repeats a rate-limited Message under the same clientMsgId until the gateway takes it", async () => {
    const { clock, sender, attempts, script } = setup();
    script.push(rateLimited(), rateLimited(), rateLimited());

    const sent = await settle(
      clock,
      sender.send("ch-a", { content: "reply", clientMsgId: "stream-1" }),
    );

    expect(sent.clientMsgId).toBe("stream-1");
    expect(attempts.map((attempt) => attempt.clientMsgId)).toEqual([
      "stream-1",
      "stream-1",
      "stream-1",
      "stream-1",
    ]);
  });

  it("gives a Message without a clientMsgId one of its own, kept across attempts", async () => {
    const { clock, sender, attempts, script } = setup();
    script.push(rateLimited(), rateLimited());

    await settle(clock, sender.send("ch-a", { content: "card" }));

    const ids = attempts.map((attempt) => attempt.clientMsgId);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(ids).size).toBe(1);
    expect(ids).toHaveLength(3);
  });

  it("repeats a Message the gateway did not acknowledge in time", async () => {
    const { clock, sender, attempts, script } = setup();
    script.push(unacknowledged());

    await settle(clock, sender.send("ch-a", { content: "reply" }));

    expect(attempts).toHaveLength(2);
  });

  it("backs off exponentially up to the cap, half of each step fixed and half random", async () => {
    const { clock, sender, script } = setup();
    script.push(...Array.from({ length: 6 }, rateLimited));

    await settle(clock, sender.send("ch-a", { content: "reply" }));

    // Steps 1 s, 2 s, 4 s, 8 s, then the 10 s cap; random() is 0.5.
    expect(clock.waits).toEqual([750, 1500, 3000, 6000, 7500, 7500]);
  });

  it.each([
    [0, [500, 1000, 2000]],
    [0.999, [999.5, 1999, 3998]],
  ])("with random() at %d waits %j", async (random, waits) => {
    const { clock, sender, script } = setup({ random: () => random });
    script.push(rateLimited(), rateLimited(), rateLimited());

    await settle(clock, sender.send("ch-a", { content: "reply" }));

    expect(clock.waits).toEqual(waits);
  });

  it("gives up at the deadline and rejects with what was not delivered and why", async () => {
    const { clock, sender, attempts, script } = setup({ deadlineMs: 5000 });
    script.push(...Array.from({ length: 20 }, rateLimited));

    const error = await failure(
      settle(
        clock,
        sender.send("ch-a", { content: "reply", clientMsgId: "stream-1" }),
      ),
    );

    expect(error).toBeInstanceOf(UndeliveredMessageError);
    expect(error).toMatchObject({
      channelId: "ch-a",
      clientMsgId: "stream-1",
      attempts: 4,
      cause: rateLimited(),
      message:
        "Message stream-1 for channel ch-a was not delivered after 4 attempts",
    });
    // 750 + 1500, then only what is left of the 5 s: the last attempt is at the deadline.
    expect(clock.waits).toEqual([750, 1500, 2750]);
    expect(clock.now()).toBe(5000);
    expect(attempts).toHaveLength(4);
  });

  it.each([
    ["a refusal by policy", new ProtocolError(4003, "Not a participant")],
    ["an invalid Message", new ProtocolError(4000, "Content too long")],
    ["a closed session", new Error("Not connected")],
  ])("does not repeat %s", async (_, refusal) => {
    const { clock, sender, attempts, script } = setup();
    script.push(refusal);

    const error = await failure(
      settle(clock, sender.send("ch-a", { content: "reply" })),
    );

    expect(error).toBeInstanceOf(UndeliveredMessageError);
    expect(error).toMatchObject({ attempts: 1, cause: refusal });
    expect(attempts).toHaveLength(1);
    expect(clock.waits).toEqual([]);
  });

  it("keeps a channel's Messages in order while the first one is retried", async () => {
    const { clock, sender, attempts, script } = setup();
    script.push(rateLimited(), rateLimited());

    const first = sender.send("ch-a", { content: "1", clientMsgId: "first" });
    const second = sender.send("ch-a", { content: "2", clientMsgId: "second" });
    const [one, two] = await settle(clock, Promise.all([first, second]));

    expect(attempts.map((attempt) => attempt.clientMsgId)).toEqual([
      "first",
      "first",
      "first",
      "second",
    ]);
    expect(one.id).toBeLessThan(two.id);
  });

  it("does not hold another channel's Message behind a retry", async () => {
    const { clock, sender, attempts, script } = setup();
    script.push(rateLimited());

    const slow = sender.send("ch-a", { content: "1", clientMsgId: "a" });
    const sent = await sender.send("ch-b", { content: "2", clientMsgId: "b" });
    await flush();

    expect(sent.channelId).toBe("ch-b");
    expect(clock.pending).toBe(1);
    await settle(clock, slow);
    expect(attempts.map((attempt) => attempt.clientMsgId)).toEqual([
      "a",
      "b",
      "a",
    ]);
  });

  it("sends the next Message of a channel after one that was given up", async () => {
    const { clock, sender, script } = setup();
    script.push(new ProtocolError(4003, "Not a participant"));

    const refused = failure(sender.send("ch-a", { content: "1" }));
    const next = sender.send("ch-a", { content: "2" });

    expect(await refused).toBeInstanceOf(UndeliveredMessageError);
    expect((await settle(clock, next)).content).toBe("2");
  });

  it("sends the parts of a reply back to back, ahead of what was handed over after them", async () => {
    const { clock, sender, attempts, script } = setup();
    script.push(rateLimited());

    const parts = sender.sendInOrder("ch-a", [
      { content: "part 1", clientMsgId: "p1" },
      { content: "part 2", clientMsgId: "p2" },
    ]);
    const card = sender.send("ch-a", { content: "card", clientMsgId: "card" });
    const stored = await settle(clock, parts);
    await settle(clock, card);

    expect(stored.map((message) => message.content)).toEqual([
      "part 1",
      "part 2",
    ]);
    expect(attempts.map((attempt) => attempt.clientMsgId)).toEqual([
      "p1",
      "p1",
      "p2",
      "card",
    ]);
  });

  it("does not send the parts after one that stays undelivered", async () => {
    const { clock, sender, attempts, script } = setup();
    script.push("accept", new ProtocolError(4003, "Not a participant"));

    const error = await failure(
      settle(
        clock,
        sender.sendInOrder("ch-a", [
          { content: "part 1", clientMsgId: "p1" },
          { content: "part 2", clientMsgId: "p2" },
          { content: "part 3", clientMsgId: "p3" },
        ]),
      ),
    );

    expect(error).toMatchObject({ clientMsgId: "p2", attempts: 1 });
    expect(attempts.map((attempt) => attempt.clientMsgId)).toEqual([
      "p1",
      "p2",
    ]);
  });

  it("counts a Message's deadline from when it was handed over, queue time included", async () => {
    const { clock, sender, attempts, script } = setup({ deadlineMs: 2000 });
    script.push(...Array.from({ length: 20 }, rateLimited));

    const first = failure(sender.send("ch-a", { content: "1" }));
    const second = failure(
      sender.send("ch-a", { content: "2", clientMsgId: "second" }),
    );
    await settle(clock, Promise.all([first, second]));

    // The second Message's time ran out behind the first: one attempt, no wait.
    expect(await second).toMatchObject({ attempts: 1 });
    expect(attempts.at(-1)?.clientMsgId).toBe("second");
    expect(clock.now()).toBe(2000);
  });

  it("holds no state for a channel once its Messages are settled", async () => {
    const { clock, sender, script } = setup();
    script.push(rateLimited());

    const sending = sender.send("ch-a", { content: "1" });
    expect(sender.busyChannels).toBe(1);
    await settle(clock, sending);
    await flush();

    expect(sender.busyChannels).toBe(0);
  });

  it("on dispose, rejects a waiting Message and the ones queued behind it, and leaves no timer", async () => {
    const { clock, sender, attempts, script } = setup();
    script.push(rateLimited());

    const waiting = failure(
      sender.send("ch-a", { content: "1", clientMsgId: "waiting" }),
    );
    const queued = failure(
      sender.send("ch-a", { content: "2", clientMsgId: "queued" }),
    );
    await flush();
    sender.dispose();

    expect(await waiting).toMatchObject({
      clientMsgId: "waiting",
      attempts: 1,
      cause: new Error("The adapter was disposed"),
    });
    expect(await queued).toMatchObject({ clientMsgId: "queued", attempts: 0 });
    expect(clock.pending).toBe(0);
    expect(attempts).toHaveLength(1);
  });
});
