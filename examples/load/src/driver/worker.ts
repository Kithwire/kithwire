import { parentPort, workerData } from "node:worker_threads";
import { delay } from "../concurrency";
import { type DriverContext, LedgerBuffer } from "./context";
import type {
  CommandMessage,
  CommandName,
  Commands,
  WorkerData,
  WorkerMessage,
} from "./protocol";
import {
  type Stop,
  startReader,
  startSender,
  startStreamer,
} from "./schedules";
import { Stats } from "./stats";
import { VirtualUser } from "./virtual-user";

const FLUSH_INTERVAL_MS = 1000;

const port = parentPort!;
const data = workerData as WorkerData;
const now = () => Date.now();
const context: DriverContext = {
  config: data.config,
  stats: new Stats(now),
  ledger: new LedgerBuffer(),
  now,
  floorId: 0,
};
const users = new Map(
  data.users.map((user) => [
    user.id,
    new VirtualUser(user.id, user.token, user.channels, context),
  ]),
);
const tokens = new Map(data.users.map((user) => [user.id, user.token]));
const content = `load ${"x".repeat(Math.max(0, data.config.contentBytes - 5))}`;
let schedules: Stop[] = [];

const post = (message: WorkerMessage) => port.postMessage(message);
const flush = () => {
  post({ kind: "ledger", batch: context.ledger.drain(), through: now() });
};
const flushing = setInterval(flush, FLUSH_INTERVAL_MS);
const user = (id: string) => {
  const found = users.get(id);
  if (!found) throw new Error(`User ${id} is not driven by this worker`);
  return found;
};
const connectedIds = () =>
  [...users.values()].filter((each) => each.connected).map((each) => each.id);

type Handlers = {
  [K in CommandName]: (
    request: Commands[K]["request"],
  ) => Promise<Commands[K]["reply"]> | Commands[K]["reply"];
};

const handlers: Handlers = {
  connect: async ({ spreadMs }) => {
    await Promise.all(
      [...users.values()].map(async (each) => {
        await delay(Math.random() * spreadMs);
        await each.connect("connect", now());
      }),
    );
    return { connected: connectedIds() };
  },
  traffic: ({ senders, streamers, readers, floorId }) => {
    context.floorId = floorId;
    schedules.push(
      ...senders.map((plan) => startSender(user(plan.userId), plan, content)),
      ...streamers.map((plan) =>
        startStreamer(user(plan.userId), plan, context),
      ),
      ...readers.map((plan) =>
        startReader(tokens.get(plan.userId)!, plan, context),
      ),
    );
    return null;
  },
  stop: async () => {
    await Promise.all(schedules.map((stop) => stop()));
    schedules = [];
    await Promise.all([...users.values()].map((each) => each.drain()));
    return null;
  },
  recover: async ({ spreadMs }) => {
    const droppedAt = now();
    for (const each of users.values()) each.drop();
    await Promise.all(
      [...users.values()].map(async (each) => {
        await delay(Math.random() * spreadMs);
        await each.recover(droppedAt);
      }),
    );
    return { recovered: connectedIds() };
  },
  collect: () => {
    const snapshot = context.stats.snapshot();
    context.stats = new Stats(now);
    return snapshot;
  },
  close: () => {
    clearInterval(flushing);
    for (const each of users.values()) each.close();
    return null;
  },
};

port.on("message", async (message: CommandMessage) => {
  try {
    const run = handlers[message.name] as (request: unknown) => unknown;
    const reply = await run(message.request);
    flush();
    post({ kind: "reply", id: message.id, reply });
  } catch (error) {
    post({ kind: "failed", id: message.id, error: String(error) });
  }
});
