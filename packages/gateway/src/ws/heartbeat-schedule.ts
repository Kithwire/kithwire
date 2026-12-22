import { Clock, Effect } from "effect";

// 15,000 sockets / 512 groups <= 30 ping writes per turn. Short test intervals
// use fewer groups so that Node's 1 ms timer floor cannot stretch a rotation.
const MAX_GROUPS = 512;

export const makeHeartbeatSchedule = Effect.fnUntraced(function* <T>(
  intervalMs: number,
  ping: (client: T) => void,
) {
  const clock = yield* Clock.Clock;
  const now = () => Number(clock.monotonicTimeNanosUnsafe()) / 1_000_000;
  const count = Math.max(1, Math.min(MAX_GROUPS, Math.floor(intervalMs)));
  const spacing = intervalMs / count;
  const started = now();
  const groups = Array.from({ length: count }, (_, i) => ({
    clients: new Set<T>(),
    due: started + (i + 1) * spacing,
  }));
  let cursor = 0;

  const add = (client: T) => {
    let group = groups[cursor]!;
    // Choose a least-loaded group, breaking ties in next-ping order. Deletion
    // never moves survivors or shortens their existing pong window.
    for (let offset = 1; offset < count && group.clients.size > 0; offset++) {
      const candidate = groups[(cursor + offset) % count]!;
      if (candidate.clients.size < group.clients.size) group = candidate;
    }
    group.clients.add(client);
    return () => {
      group.clients.delete(client);
    };
  };

  const tick = Effect.fnUntraced(function* () {
    const group = groups[cursor]!;
    // Always return to the event loop, even after a process stall. Never
    // replay overdue groups in one synchronous catch-up sweep.
    yield* Effect.sleep(Math.max(1, Math.ceil(group.due - now())));
    const clients = Array.from(group.clients);
    for (const client of clients) ping(client);
    // From completion: every socket gets a full interval to answer its ping,
    // including the final socket in this slice and a tick delayed by GC.
    group.due = now() + intervalMs;
    cursor = (cursor + 1) % count;
  });

  return { add, tick: tick() };
});
