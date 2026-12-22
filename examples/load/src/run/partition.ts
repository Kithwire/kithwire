import type { DriverConfig } from "../driver/context";
import type { WorkerData } from "../driver/protocol";
import type { FixtureUser } from "../fixture";

export interface Partition {
  data: WorkerData[];
  /** The worker index driving each user. */
  owner: Map<string, number>;
}

/** Deals the participants round-robin over at most `workers` workers. */
export function partition(
  participants: readonly FixtureUser[],
  channelsOf: ReadonlyMap<string, string[]>,
  workers: number,
  config: DriverConfig,
): Partition {
  const count = Math.max(1, Math.min(workers, participants.length));
  const data: WorkerData[] = Array.from({ length: count }, () => ({
    config,
    users: [],
  }));
  const owner = new Map<string, number>();
  participants.forEach((user, index) => {
    owner.set(user.id, index % count);
    data[index % count]!.users.push({
      id: user.id,
      token: user.token,
      channels: channelsOf.get(user.id) ?? [],
    });
  });
  return { data, owner };
}
