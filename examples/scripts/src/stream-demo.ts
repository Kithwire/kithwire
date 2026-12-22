/**
 * Stream demo for the Kithwire sample apps.
 *
 * Connects to the local gateway as the seeded Agent (`agent-eve`) and
 * drives a scripted Stream lifecycle through the public `@kithwire/chat-core`
 * client, so the web / RN samples show the reasoning panel, activity list,
 * streaming cursor, final-Message replacement, cancellation, and the
 * connection-loss / expiry cleanup without any local code changes.
 *
 * Usage (from the repo root, after `pnpm seed` and `pnpm example:services`):
 *
 *   pnpm example:stream-demo            # one pass, then exit
 *   pnpm example:stream-demo -- --loop  # repeat forever (Ctrl-C to stop)
 *
 * Env overrides:
 *   STREAM_DEMO_USER     seeded user id to act as the Agent (default: the
 *                        seeded Agent `agent-eve`)
 *   STREAM_DEMO_CHANNEL  channel id to stream into (default: 1st channel)
 *   GATEWAY_URL          REST base URL (default: the seed's gatewayUrl). The
 *                        WebSocket URL is derived by the client: ws://…/ws.
 *   STREAM_DEMO_HOLD_MS  how long to keep the last Stream open (default:
 *                        65000, the gateway's 60s expiry plus a margin; lower
 *                        it to match a custom WS_STREAM_EXPIRY_MS)
 *
 * Streams are ephemeral: nothing here is persisted except the
 * final Message that replaces the first placeholder.
 */
import {
  ChatClientImpl,
  type StreamActivityItem,
  WebSocketTransport,
} from "@kithwire/chat-core";
import { fetchDemoSession, MemoryStorage } from "@kithwire/example-shared";
import { PUBLIC_SEED_PATH, readSeedFile } from "@kithwire/example-shared/node";

const seed = readSeedFile();

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) {
    console.error(`✗ ${message}`);
    process.exit(1);
  }
  return value;
}

// Anyone the session backend serves can act as the Agent; the seeded Agent by default.
const participants = [
  { id: seed.agent.userId, displayName: seed.agent.displayName },
  ...seed.users,
];
const agentUserId = process.env["STREAM_DEMO_USER"] ?? seed.agent.userId;
const agent = required(
  participants.find((u) => u.id === agentUserId),
  `STREAM_DEMO_USER=${agentUserId} is not in ${PUBLIC_SEED_PATH}. Seeded users: ${participants
    .map((u) => u.id)
    .join(", ")}`,
);
const channelId = required(
  process.env["STREAM_DEMO_CHANNEL"] ?? seed.channels[0]?.id,
  `No channel in ${PUBLIC_SEED_PATH}. Run \`pnpm seed\`.`,
);
const gatewayUrl = process.env["GATEWAY_URL"] ?? seed.gatewayUrl;
const loop = process.argv.includes("--loop");

// Default of WS_STREAM_EXPIRY_MS in packages/gateway/src/config.ts.
const GATEWAY_STREAM_EXPIRY_MS = 60_000;
const HOLD_MS = Number(
  process.env["STREAM_DEMO_HOLD_MS"] ?? GATEWAY_STREAM_EXPIRY_MS + 5_000,
);
const STEP_MS = 600;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 23);
const log = (msg: string) => console.log(`${stamp()}  ${msg}`);

const client = new ChatClientImpl(
  new WebSocketTransport(),
  gatewayUrl,
  () => fetchDemoSession(seed.tokenBackendUrl, agent.id),
  new MemoryStorage(),
);

client.onConnectionStateChange((state) => log(`connection: ${state}`));

let shuttingDown = false;
async function shutdown(code: number): Promise<never> {
  if (!shuttingDown) {
    shuttingDown = true;
    log("disconnecting");
    await client.disconnect().catch(() => undefined);
  }
  process.exit(code);
}
process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

log(`gateway ${gatewayUrl}`);
log(`agent   ${agent.id} (${agent.displayName})`);
log(`channel ${channelId}`);
await client.connect(agent.id);

const activity = (
  status: StreamActivityItem["status"],
): StreamActivityItem[] => [
  { id: "orders", label: "Search orders", status },
  {
    id: "shipping",
    label: "Check shipping status",
    status: status === "done" ? "done" : "pending",
  },
];

const stream = (streamId: string, kind: "text" | "reasoning", text: string) =>
  client.streamMessage(channelId, streamId, kind, text);
const streamActivity = (streamId: string, items: StreamActivityItem[]) =>
  client.streamMessage(channelId, streamId, "activity", JSON.stringify(items));

async function runPass(pass: number): Promise<void> {
  log(`── pass ${pass} ──`);
  await streamToMessage();
  await streamThenCancel();
  await streamAndHold();
}

/** Stream 1: the happy path, ending in a persisted Message. */
async function streamToMessage(): Promise<void> {
  const s1 = crypto.randomUUID();
  log(`[1] ${s1} reasoning-only start (placeholder appears with empty body)`);
  stream(s1, "reasoning", "The user asked where their order is. Look it up.");
  await sleep(STEP_MS);

  log(`[2] ${s1} activity → running`);
  streamActivity(s1, activity("running"));
  await sleep(STEP_MS);

  log(`[3] ${s1} text snapshot`);
  stream(s1, "text", "Your order");
  await sleep(STEP_MS);
  log(`[3] ${s1} longer text snapshot replaces the previous one`);
  stream(s1, "text", "Your order shipped today and arrives tomorrow.");
  await sleep(STEP_MS);

  log(`[4] ${s1} activity → done`);
  streamActivity(s1, activity("done"));
  await sleep(STEP_MS);

  log(
    `[5] ${s1} final sendMessage (clientMsgId = streamId) replaces the placeholder`,
  );
  const final = await client.sendMessage(channelId, {
    content: "Your order shipped today and arrives tomorrow.",
    clientMsgId: s1,
    metadata: { agent: true, activity: activity("done") },
  }).promise;
  log(`[5] ${s1} persisted as message id ${final.id}`);
  await sleep(STEP_MS * 2);
}

/** Stream 2: cancelled, so it must disappear without a Message. */
async function streamThenCancel(): Promise<void> {
  const s2 = crypto.randomUUID();
  log(`[6] ${s2} start, then cancel`);
  stream(s2, "reasoning", "Checking the refund policy…");
  await sleep(STEP_MS);
  stream(s2, "text", "Refunds take 5–7");
  await sleep(STEP_MS);
  client.endStream(channelId, s2, "cancelled");
  log(`[6] ${s2} endStream(cancelled) — placeholder should be gone`);
  await sleep(STEP_MS * 2);
}

/** Stream 3: left open for connection-loss and expiry checks. */
async function streamAndHold(): Promise<void> {
  const s3 = crypto.randomUUID();
  log(`[7] ${s3} start and leave open`);
  stream(s3, "reasoning", "Waiting on a slow tool…");
  streamActivity(s3, [{ id: "slow", label: "Slow lookup", status: "running" }]);
  stream(
    s3,
    "text",
    "This Stream stays open. Toggle the browser offline and back online: the placeholder should vanish on reconnect.",
  );
  log(
    `[7] hint: in the viewer, DevTools → Network → Offline, wait for the reconnect banner, go Online — the placeholder is cleared on reconnect.`,
  );
  log(
    `[7] hint: stay online instead and the gateway cancels it after ${GATEWAY_STREAM_EXPIRY_MS / 1000}s of silence (stream.ended cancelled).`,
  );
  log(`[7] holding the connection open for ${HOLD_MS / 1000}s…`);
  await sleep(HOLD_MS);
  log(`[7] ${s3} should now have expired in every viewer`);
}

let pass = 1;
do {
  await runPass(pass++);
} while (loop && !shuttingDown);

await shutdown(0);
