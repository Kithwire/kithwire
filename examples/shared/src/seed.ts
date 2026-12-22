/**
 * The client-safe part of what `pnpm seed` writes (`examples/seed-public.json`):
 * identities, channels and endpoints, never a session token.
 */
export interface DemoUser {
  id: string;
  displayName: string;
}

export interface DemoAgent {
  userId: string;
  displayName: string;
}

export interface DemoChannel {
  id: string;
  name: string;
  type: string;
}

export interface PublicSeed {
  applicationId: string;
  /** Humans only: the sign-in choices. */
  users: DemoUser[];
  agent: DemoAgent;
  channels: DemoChannel[];
  gatewayUrl: string;
  tokenBackendUrl: string;
}

const RESEED = "Re-run `pnpm seed`.";

/** Validates a seed and keeps only its public fields, so a token can never pass through. */
export function parsePublicSeed(raw: unknown): PublicSeed {
  const seed = record(raw, "seed");
  const agent = record(seed["agent"], "seed.agent");
  return {
    applicationId: text(seed, "applicationId"),
    users: list(seed["users"], "seed.users").map((value) => {
      const user = record(value, "seed.users[]");
      return { id: text(user, "id"), displayName: text(user, "displayName") };
    }),
    agent: {
      userId: text(agent, "userId"),
      displayName: text(agent, "displayName"),
    },
    channels: list(seed["channels"], "seed.channels").map((value) => {
      const channel = record(value, "seed.channels[]");
      return {
        id: text(channel, "id"),
        name: text(channel, "name"),
        type: text(channel, "type"),
      };
    }),
    gatewayUrl: text(seed, "gatewayUrl"),
    tokenBackendUrl: text(seed, "tokenBackendUrl"),
  };
}

/** A seeded participant's display identity: a human or the Agent. */
export interface DemoParticipant {
  id: string;
  displayName: string;
}

/** Lookups over one seed. `findUser` offers humans only, for sign-in. */
export function createSeedDirectory(seed: PublicSeed) {
  const findUser = (id: string | null | undefined): DemoUser | null =>
    seed.users.find((user) => user.id === id) ?? null;
  return {
    findUser,
    findParticipant(id: string | null | undefined): DemoParticipant | null {
      const user = findUser(id);
      if (user) return user;
      return seed.agent.userId === id
        ? { id: seed.agent.userId, displayName: seed.agent.displayName }
        : null;
    },
    findChannel: (id: string): DemoChannel | null =>
      seed.channels.find((channel) => channel.id === id) ?? null,
  };
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${name} must be an object. ${RESEED}`);
  return value as Record<string, unknown>;
}

function list(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value))
    throw new Error(`${name} must be a list. ${RESEED}`);
  return value;
}

function text(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== "string" || field === "")
    throw new Error(`seed ${key} must be a non-empty string. ${RESEED}`);
  return field;
}
