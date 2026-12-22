/**
 * Example webhook receiver: an Agent on webhooks alone (docs/webhooks.md).
 *
 * Verifies every delivery, and answers each new Message in the seeded Agent's
 * Channels over REST as that Agent. It opens no WebSocket, so any number of
 * copies can run behind one URL.
 *
 * Usage (from the repo root, after `pnpm seed` and `pnpm example:services`):
 *
 *   1. Create a webhook endpoint for http://127.0.0.1:3300/ subscribed to
 *      `message.new` (Console → Webhooks, or the Admin API) and copy its
 *      signing secret. A local gateway accepts a loopback URL only with
 *      WEBHOOK_ALLOW_PRIVATE_NETWORKS=true.
 *   2. WEBHOOK_SECRET=whsec_… pnpm example:webhook-receiver
 *
 * Env overrides:
 *   WEBHOOK_PORT   port to listen on (default 3300), on 127.0.0.1
 *   WEBHOOK_AGENT  seeded user id to answer as (default: the seeded Agent)
 *   GATEWAY_URL    REST base URL (default: the seed's gatewayUrl)
 */
import { createServer } from "node:http";
import { fetchDemoSession } from "@kithwire/example-shared";
import { readSeedFile } from "@kithwire/example-shared/node";
import { createWebhookAgent } from "./webhook-agent";

const seed = readSeedFile();
const secret = process.env["WEBHOOK_SECRET"];
if (!secret) {
  console.error("✗ WEBHOOK_SECRET is required: the endpoint's signing secret");
  process.exit(1);
}
const port = Number(process.env["WEBHOOK_PORT"] ?? 3300);
const agentUserId = process.env["WEBHOOK_AGENT"] ?? seed.agent.userId;
const gatewayUrl = process.env["GATEWAY_URL"] ?? seed.gatewayUrl;

const handle = createWebhookAgent({
  secret,
  gatewayUrl,
  agentUserId,
  session: () => fetchDemoSession(seed.tokenBackendUrl, agentUserId),
  answer: (content) => `You said: ${content}`,
});

const stamp = () => new Date().toISOString().slice(11, 23);

const server = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    // The signature covers the bytes as they arrived: keep them unparsed.
    const body = Buffer.concat(chunks).toString("utf8");
    handle(request.headers, body).then(({ status, outcome }) => {
      // The event id and type only: never the body or the secret.
      console.log(
        `${stamp()}  ${request.headers["x-kithwire-event-type"] ?? "?"} ${
          request.headers["x-kithwire-event-id"] ?? "?"
        } attempt ${request.headers["x-kithwire-delivery-attempt"] ?? "?"} → ${status} ${outcome}`,
      );
      response.writeHead(status).end();
    });
  });
});
server.listen(port, "127.0.0.1", () =>
  console.log(
    `${stamp()}  receiving on http://127.0.0.1:${port}/ as ${agentUserId}`,
  ),
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
