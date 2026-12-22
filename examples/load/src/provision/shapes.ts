import type { ChannelShape, UserRole } from "../fixture";

export interface PlannedUser {
  id: string;
  role: UserRole;
}

export interface PlannedChannel {
  type: string;
  members: Array<{ userId: string; role: "member" | "agent" }>;
}

export interface FixturePlan {
  users: PlannedUser[];
  channels: PlannedChannel[];
}

export interface ShapeRequest {
  shape: ChannelShape;
  users: number;
  channels: number;
  agents: number;
  prefix: string;
}

export function parseShape(text: string): ChannelShape {
  if (text === "pair" || text === "pair+agent") return { kind: text };
  const room = /^room:(\d+)$/.exec(text);
  const size = Number(room?.[1]);
  if (room && size >= 2) return { kind: "room", size };
  throw new Error(
    `Invalid --channel-shape "${text}"; expected pair, pair+agent or room:<members ≥ 2>`,
  );
}

function requireCounts({ shape, users, channels, agents }: ShapeRequest) {
  const humansNeeded = shape.kind === "room" ? shape.size : 2;
  if (!Number.isInteger(users) || users < humansNeeded)
    throw new Error(`--users must be at least ${humansNeeded} for this shape`);
  if (!Number.isInteger(channels) || channels < 1)
    throw new Error("--channels must be a positive integer");
  if (shape.kind === "pair+agent" && (!Number.isInteger(agents) || agents < 1))
    throw new Error("--agents must be a positive integer for pair+agent");
}

/** Members are dealt round-robin, so users share channels evenly when channels × size exceeds users. */
export function planFixture(request: ShapeRequest): FixturePlan {
  requireCounts(request);
  const { shape, prefix } = request;
  const humans = Array.from({ length: request.users }, (_, index) => ({
    id: `${prefix}-u${index}`,
    role: "human" as const,
  }));
  const agentCount = shape.kind === "pair+agent" ? request.agents : 0;
  const agents = Array.from({ length: agentCount }, (_, index) => ({
    id: `${prefix}-a${index}`,
    role: "agent" as const,
  }));
  const size = shape.kind === "room" ? shape.size : 2;
  const channels = Array.from({ length: request.channels }, (_, channel) => {
    const members = Array.from({ length: size }, (_, seat) => ({
      userId: humans[(channel * size + seat) % humans.length]!.id,
      role: "member" as "member" | "agent",
    }));
    if (shape.kind === "pair+agent")
      members.push({
        userId: agents[channel % agents.length]!.id,
        role: "agent",
      });
    return { type: `load-${shape.kind}`, members };
  });
  return { users: [...humans, ...agents], channels };
}
