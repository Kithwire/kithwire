import {
  createSeedDirectory,
  fetchDemoSession,
  parsePublicSeed,
} from "@kithwire/example-shared";

/**
 * The demo seed embedded at build time by `next.config.mjs`. Dev-only: a real
 * consumer app gets identities from its own login, not a JSON blob.
 */
const raw = process.env["NEXT_PUBLIC_KITHWIRE_SEED"];
if (!raw) {
  throw new Error(
    "NEXT_PUBLIC_KITHWIRE_SEED is missing. Did next.config.mjs fail to load the seed?",
  );
}

export const SEED = parsePublicSeed(JSON.parse(raw));
export const { findUser, findParticipant, findChannel } =
  createSeedDirectory(SEED);

/**
 * The sample's own directory of display names, handed to the provider as
 * `resolveUserName`. A product would answer from its user service or cache.
 */
export const seedUserName = (userId: string) =>
  findParticipant(userId)?.displayName;

export const getDemoToken = (userId: string) =>
  fetchDemoSession(SEED.tokenBackendUrl, userId);
