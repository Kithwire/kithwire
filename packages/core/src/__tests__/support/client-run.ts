import { ChatClientImpl } from "../../client/chat-client-impl";
import type { ClientDeps } from "../../client/deps";
import type { ChatClientOptions } from "../../client/options";
import type { ErrorCode } from "../../protocol/errors";
import type { MessageSendFrame } from "../../protocol/frames";
import type { CacheStorage } from "../../storage/types";
import { flush } from "../../testing";
import { ManualTimers } from "./manual-timers";
import { StubTransport } from "./stub-transport";

export const channelId = "11111111-1111-4111-8111-111111111111";
export const SEND_MS = 5_000;

export interface Run {
  client: ChatClientImpl;
  transport: StubTransport;
  timers: ManualTimers;
  clock: { now: number };
  reported: unknown[];
}

/** One process: a client over `storage`, as an app launch would build it. */
export function launch(
  storage: CacheStorage,
  baseUrl = "http://gw",
  options: ChatClientOptions = {},
  environment: Partial<Pick<ClientDeps, "fetch" | "reportError">> & {
    provider?: () => Promise<string>;
  } = {},
): Run {
  const transport = new StubTransport(true);
  const timers = new ManualTimers();
  const clock = { now: Date.parse("2026-10-05T00:00:00Z") };
  const reported: unknown[] = [];
  const client = new ChatClientImpl(
    transport,
    baseUrl,
    environment.provider ?? (async () => "token"),
    storage,
    { ...options, timeouts: { sendMs: SEND_MS } },
    {
      timers,
      now: () => clock.now,
      fetch: environment.fetch,
      reportError: environment.reportError,
    },
  );
  client.onProtocolError((error) => reported.push(error));
  return { client, transport, timers, clock, reported };
}

export async function connectAs({ client, transport }: Run, userId: string) {
  const connecting = client.connect(userId);
  await flush();
  transport.emit({
    type: "connection.established",
    user_id: userId,
    connected_at: "2026-10-05T00:00:00Z",
  });
  await connecting;
}

/** What the gateway saw: the content of every message.send, in order. */
export const sent = ({ transport }: Run) =>
  transport.sent("message.send").map((frame) => frame.content);

export function send(run: Run, content: string): MessageSendFrame {
  run.client.sendMessage(channelId, { content }).promise.catch(() => {});
  const frame = run.transport
    .sent("message.send")
    .find((candidate) => candidate.content === content);
  if (!frame) throw new Error(`"${content}" was not written to the socket`);
  return frame;
}

/** A send made offline that the socket took once it reconnected. */
export function sendAfterReconnect(
  run: Run,
  content: string,
): MessageSendFrame {
  run.transport.change("reconnecting");
  run.client.sendMessage(channelId, { content }).promise.catch(() => {});
  run.transport.change("connected");
  const frame = run.transport.sent("message.send").at(-1);
  if (frame?.content !== content)
    throw new Error(`"${content}" was not written to the socket`);
  return frame;
}

/** A send made offline that no socket has taken yet. */
export function queueOffline(run: Run, content: string): void {
  run.transport.change("reconnecting");
  run.client.sendMessage(channelId, { content }).promise.catch(() => {});
}

export const ack = (run: Run, frame: MessageSendFrame, id = 41) =>
  run.transport.emit({
    type: "message.ack",
    ref: frame.ref,
    id,
    channel_id: frame.channel_id,
    client_msg_id: frame.client_msg_id,
    created_at: "2026-10-05T00:00:01Z",
  });

export const refuse = (run: Run, frame: MessageSendFrame, code: ErrorCode) =>
  run.transport.emit({
    type: "error",
    ref: frame.ref,
    code,
    message: "refused",
    ...(code === 4090 ? { id: 41, created_at: "2026-10-05T00:00:01Z" } : {}),
  });

/** The app is killed and launched again as the same user. */
export async function relaunch(storage: CacheStorage, userId = "alice") {
  const run = launch(storage);
  await connectAs(run, userId);
  return run;
}
