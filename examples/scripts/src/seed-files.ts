import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import {
  type DemoChannel,
  type PublicSeed,
  parsePublicSeed,
} from "@kithwire/example-shared";

/** What `pnpm seed` knows: the public seed plus each identity's session. */
export interface SeedOutput {
  applicationId: string;
  users: { id: string; displayName: string; token: string }[];
  agent: { userId: string; displayName: string; token: string };
  channels: DemoChannel[];
  gatewayUrl: string;
  tokenBackendUrl: string;
}

/**
 * Writes the private seed (sessions: native samples and CI) and the public
 * one the apps bundle. Only the public file may reach a client.
 */
export function writeSeedFiles(
  paths: { privatePath: string; publicPath: string },
  seed: SeedOutput,
): void {
  writeFileSync(paths.privatePath, `${JSON.stringify(seed, null, 2)}\n`);
  chmodSync(paths.privatePath, 0o600);
  writeFileSync(
    paths.publicPath,
    `${JSON.stringify(parsePublicSeed(seed), null, 2)}\n`,
  );
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/**
 * Channel ids a previous seed for the same application and gateway created,
 * so re-seeding adopts them. No previous seed adopts nothing.
 */
export function previousChannelIds(
  path: string,
  target: { applicationId: string; gatewayUrl: string },
): string[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let previous: PublicSeed;
  try {
    previous = parsePublicSeed(JSON.parse(text));
  } catch (cause) {
    throw new Error(
      `${path} is unreadable; delete it and run \`pnpm seed\` again`,
      { cause },
    );
  }
  if (
    previous.applicationId !== target.applicationId ||
    previous.gatewayUrl !== target.gatewayUrl
  )
    return [];
  return previous.channels
    .map((channel) => channel.id)
    .filter((id) => UUID.test(id));
}
