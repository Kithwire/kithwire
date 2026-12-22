import { mapConcurrent } from "../concurrency";
import type { FixtureChannel, FixtureUser } from "../fixture";
import type { ServiceRequest } from "./service-client";
import type { FixturePlan, PlannedChannel, PlannedUser } from "./shapes";

/** POST /admin/v1/.../channels accepts at most this many participants; the rest are added one by one. */
const CREATE_PARTICIPANTS_MAX = 10;

export interface ProvisionedFixture {
  users: FixtureUser[];
  channels: FixtureChannel[];
  expiresAt: number;
}

function field<T>(
  body: Record<string, unknown>,
  name: string,
  type: string,
): T {
  const value = body[name];
  if (typeof value !== type)
    throw new Error(`Gateway response lacks ${type} "${name}"`);
  return value as T;
}

async function provisionUser(request: ServiceRequest, user: PlannedUser) {
  const path = `/users/${encodeURIComponent(user.id)}`;
  await request("PUT", path, {
    nickname: user.id,
    metadata: user.role === "agent" ? { agent: true } : {},
  });
  const session = await request("POST", `${path}/session-tokens`, {});
  return {
    user: {
      id: user.id,
      role: user.role,
      token: field<string>(session, "token", "string"),
    },
    expiresAt: field<number>(session, "expires_at", "number"),
  };
}

async function provisionChannel(
  request: ServiceRequest,
  channel: PlannedChannel,
): Promise<FixtureChannel> {
  const participants = channel.members.map(({ userId, role }) => ({
    user_id: userId,
    role,
  }));
  const created = await request("POST", "/channels", {
    type: channel.type,
    participants: participants.slice(0, CREATE_PARTICIPANTS_MAX),
  });
  const id = field<string>(created, "id", "string");
  for (const participant of participants.slice(CREATE_PARTICIPANTS_MAX))
    await request("POST", `/channels/${id}/participants`, participant);
  return { id, members: channel.members.map((member) => member.userId) };
}

/** The realistic path: every user, session and channel goes through the Admin API (an API key) and its audit. */
export async function provisionViaServiceApi(
  plan: FixturePlan,
  request: ServiceRequest,
  concurrency: number,
): Promise<ProvisionedFixture> {
  await request("PUT", "/policy", { preset: "collaborative" });
  const sessions = await mapConcurrent(plan.users, concurrency, (user) =>
    provisionUser(request, user),
  );
  const channels = await mapConcurrent(plan.channels, concurrency, (channel) =>
    provisionChannel(request, channel),
  );
  return {
    users: sessions.map((session) => session.user),
    channels,
    expiresAt: sessions.reduce(
      (earliest, session) => Math.min(earliest, session.expiresAt),
      Number.POSITIVE_INFINITY,
    ),
  };
}
