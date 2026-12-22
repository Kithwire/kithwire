import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { ConnectionClosedError } from "../client/errors";
import type { ClientFrame } from "../protocol/frames";
import { sendKey } from "../queue/offline-queue";
import { flush, fuzzParameters, fuzzTimeout } from "../testing";
import { ManualTimers } from "./support/manual-timers";
import { memoryStorage } from "./support/memory-storage";
import { StubTransport } from "./support/stub-transport";

/** Who can sign in: one user id exists in two Applications. */
const IDENTITIES = [
  { applicationId: "shop", userId: "alice" },
  { applicationId: "shop", userId: "bob" },
  { applicationId: "support", userId: "alice" },
] as const;
type Identity = (typeof IDENTITIES)[number];
const nameOf = (identity: Identity) =>
  `${identity.applicationId}/${identity.userId}`;
const CHANNELS = ["ch-a", "ch-b"] as const;
const SEND_MS = 5_000;

/** What the gateway saw, across every process of the run. */
interface Wire {
  /** Counts transport.connect calls: one per socket session, across drops. */
  session: number;
  /** Counts the times a socket opened: one per connection, drops included. */
  connection: number;
  frames: Array<{
    frame: ClientFrame;
    user: string | undefined;
    session: number;
    connection: number;
  }>;
}

/** A transport whose frames on the wire remember which user's socket carried them. */
class SessionTransport extends StubTransport {
  nextUser: string | undefined;
  socketUser: string | undefined;

  constructor(private readonly gateway: Wire) {
    super();
  }

  get wire() {
    return this.gateway.frames;
  }
  get session() {
    return this.gateway.session;
  }

  override connect() {
    this.gateway.session += 1;
    this.socketUser = this.nextUser;
    this.change("connecting");
  }
  override disconnect() {
    this.socketUser = undefined;
    super.disconnect();
  }
  open() {
    this.gateway.connection += 1;
    this.change("connected");
  }
  /** The gateway refuses the session for good and the socket is gone. */
  refuse() {
    this.socketUser = undefined;
    this.change("unauthorized");
  }
  override send(frame: ClientFrame) {
    const sent = super.send(frame);
    if (sent)
      this.wire.push({
        frame,
        user: this.socketUser,
        session: this.session,
        connection: this.gateway.connection,
      });
    return sent;
  }
}

interface Send {
  /** What the gateway deduplicates on, within one sender. */
  key: string;
  user: string | undefined;
  calledAt: number;
  /** The connection that was open when it was made, if one was. */
  madeDuring: number | undefined;
  /** How many connections had opened before it was made. */
  connectionsBefore: number;
  /** `abandoned`: its process died before anything answered it. */
  outcome?: "resolved" | "rejected" | "abandoned";
  error?: unknown;
  settledAt?: number;
  wireAtSettle?: number;
}

type Step =
  | { kind: "session" | "connect"; user: Identity }
  | { kind: "token" }
  | { kind: "open" }
  | { kind: "drop" }
  | { kind: "refuseSession" }
  | { kind: "sendOnConnected"; enabled: boolean }
  | { kind: "disconnect" }
  | { kind: "restart" }
  | { kind: "send"; channel: string; reuse: number | undefined }
  | {
      kind: "ack" | "duplicate" | "duplicateWithoutId" | "refuse";
      pick: number;
    }
  | { kind: "timeout" }
  | {
      kind: "syncPage";
      channel: string;
      ids: number[];
      hasMore: boolean;
    };

const user = fc.constantFrom(...IDENTITIES);
const weighted = <T>(weight: number, arbitrary: fc.Arbitrary<T>) => ({
  weight,
  arbitrary,
});
const step: fc.Arbitrary<Step> = fc.oneof(
  // Connect, release the token and open at once, so most runs get a session.
  weighted(
    3,
    user.map((name) => ({ kind: "session", user: name }) as const),
  ),
  weighted(
    1,
    user.map((name) => ({ kind: "connect", user: name }) as const),
  ),
  weighted(2, fc.constant({ kind: "token" } as const)),
  weighted(2, fc.constant({ kind: "open" } as const)),
  weighted(2, fc.constant({ kind: "drop" } as const)),
  weighted(1, fc.constant({ kind: "disconnect" } as const)),
  weighted(1, fc.constant({ kind: "refuseSession" } as const)),
  weighted(
    1,
    fc
      .boolean()
      .map((enabled) => ({ kind: "sendOnConnected", enabled }) as const),
  ),
  weighted(1, fc.constant({ kind: "restart" } as const)),
  weighted(
    5,
    fc
      .tuple(
        fc.constantFrom(...CHANNELS),
        fc.option(fc.nat(3), { nil: undefined }),
      )
      .map(([channel, reuse]) => ({ kind: "send", channel, reuse }) as const),
  ),
  weighted(
    5,
    fc
      .tuple(
        fc.constantFrom(
          "ack",
          "ack",
          "duplicate",
          "duplicateWithoutId",
          "refuse",
        ),
        fc.nat(20),
      )
      .map(([kind, pick]) => ({ kind, pick }) as Step),
  ),
  weighted(1, fc.constant({ kind: "timeout" } as const)),
  weighted(
    4,
    fc
      .record({
        channel: fc.constantFrom(...CHANNELS),
        ids: fc.array(fc.integer({ min: 1, max: 40 }), { maxLength: 3 }),
        hasMore: fc.boolean(),
      })
      .map((page) => ({ kind: "syncPage", ...page }) as const),
  ),
);

function row(id: number, channel: string): Record<string, unknown> {
  return {
    id,
    channel_id: channel,
    sender_id: "carol",
    type: "text",
    content: `row ${id}`,
    metadata: {},
    client_msg_id: `server-${id}`,
    created_at: "2026-10-05T00:00:00Z",
  };
}

type Reply = Extract<Step, { pick: number }>;
type SyncPage = Extract<Step, { kind: "syncPage" }>;

/** One run of the app: a client, its socket and its timers. */
interface Process {
  timers: ManualTimers;
  transport: SessionTransport;
  client: ChatClientImpl;
  alive: boolean;
}

/** The running process, the storage it shares with earlier ones, and what the run observed. */
class Harness {
  readonly sends: Send[] = [];
  readonly connects: Array<{ settled: boolean }> = [];
  /**
   * At every event a subscriber saw: how many identities the client said had
   * ended, and how many of those ends it had reported by then.
   */
  readonly identityReports: Array<{ epoch: number; resets: number }> = [];
  private sendsOnConnected = false;
  /** Wire indexes of sync.requests sent in reply to a sync.response. */
  readonly replies: number[] = [];
  private readonly gateway: Wire = { session: 0, connection: 0, frames: [] };
  private readonly storage = memoryStorage().storage;
  private readonly token: () => Promise<string>;
  private process: Process;
  private currentUser: string | undefined;
  private nextServerId = 100;
  private index = 0;

  constructor(private readonly scheduler: fc.Scheduler) {
    this.token = scheduler.scheduleFunction(async () => "token");
    this.process = this.launch();
  }

  get transport(): SessionTransport {
    return this.process.transport;
  }
  private get timers(): ManualTimers {
    return this.process.timers;
  }
  private get client(): ChatClientImpl {
    return this.process.client;
  }

  private launch(): Process {
    const timers = new ManualTimers();
    const transport = new SessionTransport(this.gateway);
    const process: Process = {
      timers,
      transport,
      alive: true,
      client: new ChatClientImpl(
        transport,
        "http://gw",
        // A dead process is never handed the token it was waiting for.
        () =>
          this.token().then((token) =>
            process.alive ? token : new Promise<string>(() => {}),
          ),
        this.storage,
        { timeouts: { sendMs: SEND_MS } },
        {
          timers,
          now: () => 1_000_000,
          reportError: (error) => {
            throw error;
          },
        },
      ),
    };
    this.observe(process.client);
    return process;
  }

  /** Subscribes as an app would: to identity ends and to the connection. */
  private observe(client: ChatClientImpl) {
    let resets = 0;
    const report = () =>
      this.identityReports.push({ epoch: client.identityEpoch, resets });
    client.onIdentityReset(() => {
      resets += 1;
      report();
    });
    client.onConnectionStateChange((state) => {
      report();
      if (state === "connected" && this.sendsOnConnected)
        this.send(CHANNELS[0], undefined);
    });
  }

  /** The process dies with its sockets, timers and promises; storage stays. */
  private restart() {
    this.process.alive = false;
    for (const send of this.sends) {
      send.outcome ??= "abandoned";
      send.settledAt ??= this.index;
    }
    for (const attempt of this.connects) attempt.settled = true;
    this.currentUser = undefined;
    this.process = this.launch();
  }

  async apply(step: Step): Promise<void> {
    this.index += 1;
    switch (step.kind) {
      case "session":
        this.connect(step.user);
        await this.releaseTokens();
        this.open();
        return;
      case "connect":
        return this.connect(step.user);
      case "token":
        if (this.scheduler.count() > 0) await this.scheduler.waitOne();
        return;
      case "open":
        return this.open();
      case "drop":
        if (this.transport.state === "connected")
          this.transport.change("reconnecting");
        return;
      case "refuseSession":
        if (this.transport.socketUser === undefined) return;
        this.currentUser = undefined;
        return this.transport.refuse();
      case "sendOnConnected":
        this.sendsOnConnected = step.enabled;
        return;
      case "disconnect":
        return this.client.disconnect();
      case "restart":
        return this.restart();
      case "send":
        return this.send(step.channel, step.reuse);
      case "timeout":
        return this.timers.advance(SEND_MS);
      case "syncPage":
        return this.syncPage(step);
      default:
        return this.reply(step);
    }
  }

  /** Releases every token, ends the session and lets every deadline pass. */
  async windDown(): Promise<void> {
    await this.releaseTokens();
    await this.client.disconnect();
    this.timers.advance(60_000);
    await flush();
  }

  private async releaseTokens() {
    while (this.scheduler.count() > 0) await this.scheduler.waitOne();
    await flush();
  }

  private connect(identity: Identity) {
    const user = nameOf(identity);
    // Sends made before the first connect belong to the identity it names;
    // those of a process that died before it connected, or that a refused
    // session failed at once, never had one.
    for (const send of this.sends)
      if (send.outcome === undefined) send.user ??= user;
    this.currentUser = user;
    this.transport.nextUser = user;
    const attempt = { settled: false };
    this.connects.push(attempt);
    const settle = () => {
      attempt.settled = true;
    };
    this.client.configure({ applicationId: identity.applicationId });
    this.client.connect(identity.userId).then(settle, settle);
  }

  private open() {
    const { transport } = this;
    if (
      transport.socketUser === undefined ||
      (transport.state !== "connecting" && transport.state !== "reconnecting")
    )
      return;
    const userId = transport.socketUser.split("/")[1] ?? "";
    transport.open();
    // A subscriber may have ended the session the socket opened for.
    if (transport.socketUser === undefined) return;
    transport.emit({
      type: "connection.established",
      user_id: userId,
      connected_at: "2026-10-05T00:00:00Z",
    });
  }

  private send(channel: string, reuse: number | undefined) {
    const clientMsgId =
      reuse === undefined ? `fresh-${this.index}` : `reused-${reuse}`;
    const send: Send = {
      key: sendKey({ channel_id: channel, client_msg_id: clientMsgId }),
      user: this.currentUser,
      calledAt: this.index,
      madeDuring:
        this.transport.state === "connected"
          ? this.gateway.connection
          : undefined,
      connectionsBefore: this.gateway.connection,
    };
    this.sends.push(send);
    this.client
      .sendMessage(channel, { content: "hi", clientMsgId })
      .promise.then(
        () => {
          send.outcome ??= "resolved";
          send.settledAt ??= this.index;
        },
        (error: unknown) => {
          send.outcome ??= "rejected";
          send.error = error;
          send.settledAt ??= this.index;
          send.wireAtSettle ??= this.transport.wire.length;
        },
      );
  }

  /** The server answers one message.send this socket carried. */
  private reply({ kind, pick }: Reply) {
    const frames = this.transport.wire.filter(
      ({ frame, user }) =>
        frame.type === "message.send" && user === this.transport.socketUser,
    );
    const target = frames[pick % Math.max(frames.length, 1)]?.frame;
    if (target?.type !== "message.send") return;
    const id = this.nextServerId++;
    if (kind === "ack")
      return this.transport.emit({
        type: "message.ack",
        ref: target.ref,
        id,
        channel_id: target.channel_id,
        client_msg_id: target.client_msg_id,
        created_at: "2026-10-05T00:00:01Z",
      });
    this.transport.emit({
      type: "error",
      ref: target.ref,
      code: kind === "refuse" ? 4003 : 4090,
      message: "refused",
      ...(kind === "duplicate"
        ? { id, created_at: "2026-10-05T00:00:01Z" }
        : {}),
    });
  }

  private syncPage({ channel, ids, hasMore }: SyncPage) {
    const before = this.transport.wire.length;
    this.transport.emitWire({
      type: "sync.response",
      channel_id: channel,
      messages: ids.map((id) => row(id, channel)),
      has_more: hasMore,
    });
    this.transport.wire.slice(before).forEach((entry, offset) => {
      if (entry.frame.type === "sync.request")
        this.replies.push(before + offset);
    });
  }
}

async function run(scheduler: fc.Scheduler, steps: Step[]) {
  const harness = new Harness(scheduler);
  for (const step of steps) {
    await harness.apply(step);
    await flush();
  }
  await harness.windDown();
  return harness;
}

function expectEverythingSettled({ sends, connects }: Harness) {
  for (const send of sends) expect(send.outcome).toBeDefined();
  for (const attempt of connects) expect(attempt.settled).toBe(true);
}

/** A message.send leaves only on its own user's socket. */
function expectOwnSockets({ transport, sends }: Harness) {
  for (const { frame, user } of transport.wire) {
    if (frame.type !== "message.send") continue;
    const owners = sends.filter((send) => send.key === sendKey(frame));
    expect(owners.map((send) => send.user)).toContain(user);
  }
}

/**
 * One connection carries a send once: as the replay of what was unanswered
 * when it opened, or when it is made. A send made from a connection listener
 * is not also part of the replay.
 */
function expectNothingTwicePerConnection({ transport, sends }: Harness) {
  const carried = new Map<string, number>();
  for (const { frame, connection } of transport.wire) {
    if (frame.type !== "message.send") continue;
    const key = `${connection} ${sendKey(frame)}`;
    carried.set(key, (carried.get(key) ?? 0) + 1);
  }
  for (const [key, times] of carried) {
    const connection = Number(key.slice(0, key.indexOf(" ")));
    const same = sends.filter((send) => `${connection} ${send.key}` === key);
    const made = same.filter((send) => send.madeDuring === connection).length;
    const replayed = same.some((send) => send.connectionsBefore < connection);
    expect(times).toBeLessThanOrEqual(made + (replayed ? 1 : 0));
  }
}

/**
 * A subscriber never sees an identity ended that it was not told about: the
 * epoch changes with its report, not some events earlier.
 */
function expectIdentityEndsReported({ identityReports }: Harness) {
  for (const { epoch, resets } of identityReports) expect(epoch).toBe(resets);
}

/**
 * Nothing goes out for a send a disconnect or user switch failed, unless it
 * is sent again or a process that died left the same id in storage: neither
 * a later connection nor a later process brings a closed send back.
 */
function expectNothingAfterClosing({ transport, sends }: Harness) {
  for (const send of sends) {
    if (!(send.error instanceof ConnectionClosedError)) continue;
    const resent = sends.some(
      (other) =>
        other.key === send.key &&
        (other.calledAt > send.settledAt! || other.outcome === "abandoned"),
    );
    const leaked = transport.wire
      .slice(send.wireAtSettle)
      .some(
        ({ frame }) =>
          frame.type === "message.send" && sendKey(frame) === send.key,
      );
    if (!resent) expect(leaked).toBe(false);
  }
}

/**
 * Each sync reply asks past the previous request for its channel in the
 * same socket session, so a server that never advances cannot keep the
 * client asking.
 */
function expectSyncAdvances({ transport, replies }: Harness) {
  for (const request of replies) {
    const { frame, session } = transport.wire[request]!;
    if (frame.type !== "sync.request") continue;
    const earlier = transport.wire
      .slice(0, request)
      .filter((entry) => entry.session === session)
      .flatMap(({ frame: sent }) =>
        sent.type === "sync.request" ? sent.channels : [],
      );
    for (const { channel_id, last_msg_id } of frame.channels) {
      const previous = earlier
        .filter((channel) => channel.channel_id === channel_id)
        .at(-1);
      if (previous) expect(last_msg_id).toBeGreaterThan(previous.last_msg_id);
    }
  }
}

describe("ChatClientImpl under any interleaving of sends, server replies and connection changes", () => {
  it(
    "settles every send, sends nothing a disconnect failed or twice per connection, reports every ended identity, and never mixes identities or loops sync",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.scheduler(),
          fc.array(step, { minLength: 4, maxLength: 40 }),
          async (scheduler, steps) => {
            const harness = await run(scheduler, steps);
            expectEverythingSettled(harness);
            expectOwnSockets(harness);
            expectNothingAfterClosing(harness);
            expectNothingTwicePerConnection(harness);
            expectIdentityEndsReported(harness);
            expectSyncAdvances(harness);
          },
        ),
        fuzzParameters(1000),
      );
    },
    fuzzTimeout() ?? 30_000,
  );
});
