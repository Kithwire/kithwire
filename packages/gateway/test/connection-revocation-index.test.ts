import { Effect } from "effect";
import { expect, it } from "vitest";
import type { Connection } from "../src/ws/connection";
import { ConnectionRegistry } from "../src/ws/connection-registry";

const connection = (
  id: string,
  app: string,
  user: string,
  session: string,
): Connection => ({
  id,
  userId: user,
  principal: {
    applicationId: app,
    userId: user,
    sessionId: session,
    expiresAt: 1000,
  },
  send: () => Effect.void,
  sendEncoded: () => Effect.void,
  close: () => Effect.void,
});

it("looks up only the notified session or application's user, removing closed sockets from both indexes", () => {
  const registry = new ConnectionRegistry();
  const first = connection("one", "app-a", "user", "session");
  const tab = connection("tab", "app-a", "user", "session");
  const newSession = connection("new", "app-a", "user", "new-session");
  const otherApp = connection("other", "app-b", "user", "other-session");
  for (const socket of [first, tab, newSession, otherApp])
    registry.add(socket, ["channel"]);
  expect(registry.affected({ sid: "session" })).toEqual([first, tab]);
  expect(registry.affected({ app: "app-a", user_id: "user" })).toEqual([
    first,
    tab,
    newSession,
  ]);
  expect(registry.affected({ app: "app-b", user_id: "user" })).toEqual([
    otherApp,
  ]);
  registry.remove(first);
  registry.remove(tab);
  expect(registry.affected({ sid: "session" })).toEqual([]);
  expect(registry.affected({ app: "app-a", user_id: "user" })).toEqual([
    newSession,
  ]);
  expect(registry.affected({ sid: "missing" })).toEqual([]);
});
