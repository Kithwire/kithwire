import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type ChannelShape =
  | { kind: "pair" }
  | { kind: "pair+agent" }
  | { kind: "room"; size: number };

export type UserRole = "human" | "agent";

export interface FixtureUser {
  id: string;
  role: UserRole;
  token: string;
}

export interface FixtureChannel {
  id: string;
  members: string[];
}

export interface Fixture {
  version: 1;
  gatewayUrl: string;
  applicationId: string;
  mode: "service-api" | "direct-sql";
  shape: ChannelShape;
  createdAt: string;
  /** Earliest session expiry, epoch ms. */
  expiresAt: number;
  users: FixtureUser[];
  channels: FixtureChannel[];
}

export const DEFAULT_FIXTURE_PATH = fileURLToPath(
  new URL("../fixture.json", import.meta.url),
);

export function writeFixture(path: string, fixture: Fixture): void {
  writeFileSync(path, `${JSON.stringify(fixture)}\n`, { mode: 0o600 });
}

export function readFixture(path: string, nowMs: number): Fixture {
  const fixture = JSON.parse(readFileSync(path, "utf8")) as Fixture;
  if (
    fixture.version !== 1 ||
    !Array.isArray(fixture.users) ||
    !Array.isArray(fixture.channels)
  )
    throw new Error(`${path} is not a version 1 load fixture`);
  if (fixture.expiresAt <= nowMs)
    throw new Error(`${path} holds expired sessions; run load:provision again`);
  const ids = new Set(fixture.users.map((user) => user.id));
  for (const channel of fixture.channels)
    for (const member of channel.members)
      if (!ids.has(member))
        throw new Error(
          `${path}: channel ${channel.id} names unknown ${member}`,
        );
  return fixture;
}

/** Each user's channels, in fixture order. */
export function channelsByUser(fixture: Fixture): Map<string, string[]> {
  const result = new Map<string, string[]>(
    fixture.users.map((user) => [user.id, []]),
  );
  for (const channel of fixture.channels)
    for (const member of channel.members) result.get(member)?.push(channel.id);
  return result;
}
