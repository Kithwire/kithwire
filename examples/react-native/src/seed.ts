import {
  createSeedDirectory,
  fetchDemoSession,
  parsePublicSeed,
} from "@kithwire/example-shared";
/**
 * The demo seed, bundled by Metro from what `pnpm seed` writes. Dev-only: a
 * real consumer app gets identities from its own login.
 *
 * On a physical device `localhost` is the phone: set `KITHWIRE_GATEWAY_URL` to
 * your LAN address before `pnpm seed` (README "Physical device / LAN IP").
 */
import seed from "../../seed-public.json";

export const SEED = parsePublicSeed(seed);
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
