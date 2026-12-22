/**
 * Runnable harness for the Kithwire ↔ Eve adapter, without Eve.
 *
 * Connects to the local gateway as the seeded Agent (`agent-eve`) and drives
 * the real `KithwireEveAdapter` from a scripted fake Eve session, so the sample
 * apps show the full mapping — typing, reasoning, activity, streamed text,
 * an Agent Input card round-trip, the final Message replacing the
 * placeholder — with no Eve install, Node 24, or model key.
 *
 * Usage (repo root, after `pnpm seed` and `pnpm example:services`):
 *
 *   pnpm example:eve-harness
 *
 * Then, as Alice or Bob in a sample app:
 *   any text   → reasoning, one tool step, a streamed reply
 *   "ask"      → an Agent Input card; the reply continues once it is answered
 *   "fail"     → a failed turn: Stream ends `failed`, then an error Message
 *   "cancel"   → a cancelled turn: the placeholder disappears
 *
 * Env: GATEWAY_URL (default: the seed's gatewayUrl).
 */
import { ChatClientImpl, WebSocketTransport } from "@kithwire/chat-core";
import { fetchDemoSession, MemoryStorage } from "@kithwire/example-shared";
import { readSeedFile } from "@kithwire/example-shared/node";
import { KithwireEveAdapter } from "./adapter";
import type { EveDispatcher, EveInputResponse, EveUserContent } from "./types";

const seed = readSeedFile();
const agent = seed.agent;
const gatewayUrl = process.env["GATEWAY_URL"] ?? seed.gatewayUrl;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) =>
  console.log(`${new Date().toISOString().slice(11, 23)}  ${msg}`);

const client = new ChatClientImpl(
  new WebSocketTransport(),
  gatewayUrl,
  () => fetchDemoSession(seed.tokenBackendUrl, agent.userId),
  new MemoryStorage(),
);

/** Parked `ask` turns, resumed by `respond`. One per channel, like Eve. */
const parked = new Map<
  string,
  (responses: readonly EveInputResponse[]) => void
>();

async function streamText(channelId: string, text: string) {
  for (const word of text.split(/(?<= )/)) {
    adapter.messageAppended(channelId, word);
    await sleep(60);
  }
}

async function runTurn(channelId: string, input: string) {
  const command = input.trim().toLowerCase();
  adapter.turnStarted(channelId);
  await sleep(400);
  await think(channelId, input);

  if (command === "cancel") {
    await streamText(channelId, "Starting an answer that will be cancelled");
    adapter.turnCancelled(channelId);
    return;
  }
  const lookedUp = await lookUpOrder(channelId, command !== "fail");
  if (!lookedUp) {
    await adapter.turnFailed(channelId, {
      code: "MODEL_CALL_FAILED",
      message: "scripted failure",
    });
    return;
  }
  const choice = command === "ask" ? await askShipping(channelId) : "";
  const reply = `You said "${input}". Order #4521 shipped today.${choice}`;
  await streamText(channelId, reply);
  await adapter.messageCompleted(channelId, {
    message: reply,
    finishReason: "stop",
  });
  adapter.turnCompleted(channelId);
}

async function think(channelId: string, input: string) {
  for (const delta of [
    "The user wrote: ",
    `"${input}". `,
    "Decide how to answer.",
  ]) {
    adapter.reasoningAppended(channelId, delta);
    await sleep(250);
  }
}

/** One tool step; `succeeds: false` scripts a failed tool. */
async function lookUpOrder(channelId: string, succeeds: boolean) {
  const callId = crypto.randomUUID();
  adapter.actionsRequested(channelId, {
    actions: [{ callId, kind: "tool-call", toolName: "lookup_order" }],
    presentation: { [callId]: { label: "lookup_order #4521" } },
  });
  await sleep(900);
  adapter.actionResult(channelId, {
    result: { callId, toolName: "lookup_order" },
    status: succeeds ? "completed" : "failed",
  });
  if (!succeeds) await sleep(300);
  return succeeds;
}

/** An interim Message, then an Agent Input card; resolves with the answer. */
async function askShipping(channelId: string): Promise<string> {
  const interim = "I found the order. One question first.";
  await streamText(channelId, interim);
  await adapter.messageCompleted(channelId, {
    message: interim,
    finishReason: "tool-calls",
  });
  const answered = new Promise<readonly EveInputResponse[]>((resolveAnswer) =>
    parked.set(channelId, resolveAnswer),
  );
  await adapter.inputRequested(channelId, [
    {
      requestId: crypto.randomUUID(),
      kind: "question",
      prompt: "How should I ship the replacement?",
      options: [
        { id: "standard", label: "Standard" },
        { id: "express", label: "Express" },
      ],
      action: { callId: crypto.randomUUID(), toolName: "ask_question" },
    },
  ]);
  log(`[${channelId}] parked on Agent Input`);
  const [response] = await answered;
  return ` Shipping it ${response?.optionId ?? response?.text}.`;
}

const text = (message: EveUserContent) =>
  typeof message === "string"
    ? message
    : message
        .map((p) => (p.type === "text" ? p.text : `[${p.filename}]`))
        .join(" ");

const fakeEve: EveDispatcher = {
  async send(channelId, message, auth) {
    log(`[${channelId}] ${auth.principalId}: ${text(message)}`);
    runTurn(channelId, text(message)).catch((error) =>
      log(`turn crashed: ${(error as Error).message}`),
    );
  },
  async respond(channelId, responses) {
    log(`[${channelId}] input answered: ${JSON.stringify(responses)}`);
    parked.get(channelId)?.(responses);
    parked.delete(channelId);
  },
};

const adapter = new KithwireEveAdapter(client, fakeEve, {
  agentUserId: agent.userId,
  persistReasoning: process.argv.includes("--persist-reasoning"),
});

client.onConnectionStateChange((state) => log(`connection: ${state}`));
adapter.start();
await client.connect(agent.userId);
log(
  `listening as ${agent.userId} on ${gatewayUrl}. Send "ask", "fail", "cancel", or anything.`,
);

process.on("SIGINT", async () => {
  adapter.dispose();
  await client.disconnect().catch(() => undefined);
  process.exit(0);
});
