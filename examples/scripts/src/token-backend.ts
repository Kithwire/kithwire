/** LOCAL DEMO ONLY: the selector simulates product login for the fixed demo users.
 * A real backend must authenticate the person and derive user_id from that identity.
 * Bind to loopback; the API key is never included in responses or logs. */
import { isDemoPersonId } from "@kithwire/example-shared";
import { isKithwireError } from "@kithwire/server";
import Fastify from "fastify";
import { config } from "./config";
import { readExampleApiKey } from "./example-api-key";
import { kithwireWith } from "./kithwire";

// KITHWIRE_API_KEY, or the key `pnpm seed` stores; read per request, so a seed
// that runs (or rolls the key) after this backend starts needs no restart.
const exampleKithwire = () => {
  const apiKey = config.apiKey ?? readExampleApiKey(config.applicationId);
  return apiKey === undefined ? undefined : kithwireWith(apiKey);
};
const server = Fastify({ logger: false });
server.addHook("onRequest", async (incoming, reply) => {
  const origin = incoming.headers.origin;
  if (origin && config.corsOrigins.includes(origin)) {
    reply
      .header("Access-Control-Allow-Origin", origin)
      .header("Vary", "Origin")
      .header("Access-Control-Allow-Methods", "POST, OPTIONS")
      .header("Access-Control-Allow-Headers", "Content-Type");
  }
});
server.options("/session", async (_, reply) => reply.code(204).send());
server.post<{ Body: { user_id?: string } }>(
  "/session",
  async (incoming, reply) => {
    const user = incoming.body?.user_id;
    if (!isDemoPersonId(user))
      return reply.code(400).send({ error: "Unknown demo user" });
    const kithwire = exampleKithwire();
    if (kithwire === undefined)
      return reply
        .code(503)
        .send({ error: "Run pnpm seed to create the example API key" });
    try {
      const session = await kithwire.users.sessions.issue(user);
      return {
        token: session.token,
        session_id: session.sessionId,
        expires_at: Date.parse(session.expiresAt),
      };
    } catch (error) {
      // A disabled User, or one the seed has not created.
      if (
        isKithwireError(error, "forbidden") ||
        isKithwireError(error, "not_found")
      )
        return reply.code(401).send({ error: "Kithwire session unavailable" });
      // A KithwireError names the request and its id, never the key.
      console.error("Kithwire session request failed:", error);
      return reply
        .code(502)
        .send({ error: "Kithwire session service unavailable" });
    }
  },
);
await server.listen({ host: "127.0.0.1", port: config.tokenBackendPort });
console.log("Local example session endpoint listening on loopback");
