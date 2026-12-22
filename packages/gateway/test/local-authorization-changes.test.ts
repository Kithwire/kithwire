import { HttpApiGroup } from "effect/http-api";
import { HttpServerRequest } from "effect/http";
import { AdminApi } from "../src/rest/api/admin-api";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { Access, deliveryDecision } from "../src/auth/access";
import { adminChannelHandlers } from "../src/rest/server/admin-channel-handlers";
import { Connections } from "../src/ws/connections";
import { deliveryFixture } from "./helpers/delivery-fixture";

const context = <Name extends keyof typeof AdminApi.endpoints>(name: Name) => {
  const group: unknown = AdminApi;
  if (!HttpApiGroup.isHttpApiGroup(group))
    throw new Error("Expected the Admin API group");
  return {
    request: HttpServerRequest.fromWeb(new Request("http://localhost/")),
    endpoint: AdminApi.endpoints[name],
    group,
  };
};

it.effect(
  "committed Admin API membership, admin, channel and policy changes are visible before notifications",
  () => {
    const fixture = deliveryFixture(2, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const access = yield* Access;
      const handlers = yield* adminChannelHandlers;
      const channelId = fixture.channels[0]!.id;
      const principal = fixture.principals[1]!;
      const params = {
        app: fixture.app.id,
        channelId,
        userId: principal.userId,
      };
      yield* (yield* Connections).add(fixture.makeConnection(1).connection, [
        channelId,
      ]);
      const require = access.require(principal, "message.send", {
        kind: "channel",
        channelId,
      });
      yield* require;
      yield* handlers.removeMember({
        ...context("removeMember"),
        params,
        query: {},
      });
      assert.strictEqual((yield* Effect.flip(require)).status, 403);
      yield* handlers.addMember({
        ...context("addMember"),
        params,
        query: {},
        payload: { user_id: principal.userId, role: "member" },
      });
      assert.include(yield* require, "message.send");
      yield* handlers.updateChannel({
        ...context("updateChannel"),
        params,
        query: {},
        payload: { status: "archived" },
      });
      assert.strictEqual((yield* Effect.flip(require)).status, 403);
      yield* handlers.updateChannel({
        ...context("updateChannel"),
        params,
        query: {},
        payload: { status: "active" },
      });
      assert.include(yield* require, "message.send");
      yield* handlers.putPolicy({
        ...context("putPolicy"),
        params: { app: fixture.app.id },
        query: {},
        payload: {
          preset: "collaborative",
          deny: { member: ["message.send"] },
        },
      });
      assert.strictEqual((yield* Effect.flip(require)).status, 403);
      yield* handlers.assignAdmin({
        ...context("assignAdmin"),
        params,
        query: {},
      });
      assert.include(yield* require, "message.send");
      yield* handlers.removeAdmin({
        ...context("removeAdmin"),
        params,
        query: {},
      });
      assert.strictEqual((yield* Effect.flip(require)).status, 403);
      yield* handlers.putPolicy({
        ...context("putPolicy"),
        params: { app: fixture.app.id },
        query: {},
        payload: {
          preset: "collaborative",
          deny: { member: ["channel.read"] },
        },
      });
      const delivery = yield* access.delivery([principal], [channelId]);
      assert.strictEqual(
        deliveryDecision(delivery, principal, channelId, 0),
        "denied",
      );
    }).pipe(Effect.provide(fixture.layer));
  },
);
