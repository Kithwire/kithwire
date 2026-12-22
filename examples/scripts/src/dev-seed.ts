/** Development backend: registers profiles and requests sessions through
 * @kithwire/server with an API key. The key is KITHWIRE_API_KEY or the private
 * examples/backend-api-key.json, which this seed creates (or rolls) with
 * pnpm apikey:create when it is missing or refused. Clients receive only
 * Kithwire session tokens.
 * Start the gateway before running pnpm seed. */
import { DEMO_PEOPLE } from "@kithwire/example-shared";
import {
  PUBLIC_SEED_PATH,
  SEED_OUTPUT_PATH,
} from "@kithwire/example-shared/node";
import {
  isKithwireError,
  type Policy,
  type KithwireServer,
} from "@kithwire/server";
import { config, required } from "./config";
import { seedDemoChannels } from "./demo-channels";
import {
  createExampleApiKey,
  readExampleApiKey,
  writeExampleApiKey,
} from "./example-api-key";
import { kithwireWith } from "./kithwire";
import { previousChannelIds, writeSeedFiles } from "./seed-files";

const { applicationId, gatewayUrl } = config;
const POLICY: Policy = { preset: "collaborative" };
const AGENT_RATE_LIMIT_MULTIPLIER = 5;

/** A client with a working key; the first call it makes sets the policy. */
async function seedClient(): Promise<KithwireServer> {
  if (config.apiKey) return kithwireWith(config.apiKey);
  const stored = readExampleApiKey(applicationId);
  if (stored !== undefined) {
    const kithwire = kithwireWith(stored);
    try {
      await kithwire.policy.replace(POLICY);
      return kithwire;
    } catch (error) {
      // Another database, a rolled or revoked key: make a fresh one.
      if (
        !isKithwireError(error, "unauthorized") &&
        !isKithwireError(error, "forbidden")
      )
        throw error;
    }
  }
  const secret = createExampleApiKey(applicationId);
  writeExampleApiKey(applicationId, secret);
  console.log(
    `Stored the example backend's API key for ${applicationId} in ignored examples/backend-api-key.json`,
  );
  return kithwireWith(secret);
}

const kithwire = await seedClient();
await kithwire.policy.replace(POLICY);
const sessions = new Map<string, string>();
for (const person of DEMO_PEOPLE) {
  await kithwire.users.upsert(person.id, {
    nickname: person.displayName,
    profileUrl: `https://api.dicebear.com/7.x/${person.isAgent ? "bottts" : "avataaars"}/svg?seed=${person.id}`,
    // The Agent serves every demo conversation (docs/eve-integration.md).
    rateLimitMultiplier: person.isAgent ? AGENT_RATE_LIMIT_MULTIPLIER : 1,
  });
  const session = await kithwire.users.sessions.issue(person.id);
  sessions.set(person.id, session.token);
}
const sessionOf = (id: string) =>
  required(sessions.get(id), `session of ${id}`);
const agent = DEMO_PEOPLE.find((person) => person.isAgent);
if (!agent) throw new Error("DEMO_PEOPLE has no Agent");
const channels = await seedDemoChannels(
  required(config.databaseUrl, "DATABASE_URL"),
  applicationId,
  kithwire,
  previousChannelIds(SEED_OUTPUT_PATH, { applicationId, gatewayUrl }),
);
writeSeedFiles(
  { privatePath: SEED_OUTPUT_PATH, publicPath: PUBLIC_SEED_PATH },
  {
    applicationId,
    users: DEMO_PEOPLE.filter((person) => !person.isAgent).map((person) => ({
      id: person.id,
      displayName: person.displayName,
      token: sessionOf(person.id),
    })),
    agent: {
      userId: agent.id,
      displayName: agent.displayName,
      token: sessionOf(agent.id),
    },
    channels,
    gatewayUrl,
    tokenBackendUrl: config.tokenBackendUrl,
  },
);
console.log(
  "Seeded Kithwire profiles, channels and sessions; wrote ignored examples/seed-output.json (sessions) and examples/seed-public.json (apps)",
);
