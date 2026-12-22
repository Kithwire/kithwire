// What the compiler accepts and refuses: `tsc -p tsconfig.test.json` (the
// package's typecheck) is what checks this file; running it proves nothing more.
import { describe, expectTypeOf, it } from "vitest";
import type {
  KithwireApiError,
  KithwireChannelFullError,
  KithwireError,
  KithwireTimeoutError,
} from "../errors";
import { isKithwireApiError, isKithwireError } from "../errors";
import { createKithwireServer } from "../kithwire-server";
import type {
  Channel,
  ChannelWithParticipants,
  IssuedSession,
  Message,
  MessagePage,
  Session,
} from "../types";

// No call below is ever made: each sits in a function nobody runs.
const kithwire = createKithwireServer({
  baseUrl: "https://kithwire.test",
  apiKey: "kithwire_sk_test",
  applicationId: "demo",
});
const caught: unknown = new Error("Refused");

describe("the types", () => {
  it("give a created or updated Channel everything a Channel has", () => {
    expectTypeOf<ChannelWithParticipants>().toExtend<Channel>();
    expectTypeOf(kithwire.channels.create).returns.resolves.toExtend<Channel>();
    expectTypeOf(kithwire.channels.update).returns.resolves.toExtend<Channel>();
  });

  it("return every timestamp as a string", () => {
    expectTypeOf<IssuedSession["expiresAt"]>().toEqualTypeOf<string>();
    expectTypeOf<Session["expiresAt"]>().toEqualTypeOf<string>();
    expectTypeOf<Channel["lastMessageAt"]>().toEqualTypeOf<string | null>();
  });

  it("page Messages as `items`, like every other list", () => {
    expectTypeOf<MessagePage["items"]>().toEqualTypeOf<Message[]>();
  });

  it("require at least one field of a change", () => {
    const changes = () => [
      kithwire.application.update({ name: "Demo" }),
      kithwire.application.update({ sessionTtlSeconds: 60 }),
      kithwire.webhooks.update("w", { enabled: false }),
      kithwire.channels.update("c", { status: "ended" }),
      kithwire.channels.update("c", { metadata: {} }),
      kithwire.apiKeys.update("k", { grants: ["audit.read"] }),
      // @ts-expect-error No field.
      kithwire.application.update({}),
      // @ts-expect-error No field.
      kithwire.channels.update("c", {}),
      // @ts-expect-error No field.
      kithwire.apiKeys.update("k", {}),
      // @ts-expect-error No field.
      kithwire.webhooks.update("w", {}),
    ];
    expectTypeOf(changes).toBeFunction();
  });

  it("allow a session one way of saying when it ends", () => {
    const sessions = () => [
      kithwire.users.sessions.issue("alice"),
      kithwire.users.sessions.issue("alice", { ttlSeconds: 900 }),
      kithwire.users.sessions.issue("alice", {
        expiresAt: "2027-01-01T00:00:00Z",
      }),
      kithwire.users.sessions.issue("alice", { expiresAt: new Date() }),
      kithwire.users.sessions.issue("alice", {
        expiresAt: Date.now() + 60_000,
      }),
      // @ts-expect-error One or the other.
      kithwire.users.sessions.issue("alice", { ttlSeconds: 1, expiresAt: 2 }),
    ];
    expectTypeOf(sessions).toBeFunction();
  });

  it("allow history one direction", () => {
    const history = () => [
      kithwire.channels.messages.list("c"),
      kithwire.channels.messages.list("c", { before: 9, limit: 10 }),
      kithwire.channels.messages.listAll("c", { after: 2 }),
      // @ts-expect-error One or the other.
      kithwire.channels.messages.list("c", { before: 9, after: 2 }),
      // @ts-expect-error One or the other.
      kithwire.channels.messages.listAll("c", { before: 9, after: 2 }),
    ];
    expectTypeOf(history).toBeFunction();
  });

  it("take request options last on every method", () => {
    const signal = new AbortController().signal;
    const options = { signal, timeoutMs: 1000, requestId: "r" };
    const calls = () => [
      kithwire.application.get(options),
      kithwire.policy.replace({ preset: "collaborative" }, options),
      kithwire.users.upsert("alice", {}, options),
      kithwire.users.listAll({}, options),
      kithwire.users.sessions.issue("alice", {}, options),
      kithwire.users.sessions.revokeAll("alice", options),
      kithwire.sessions.revoke("s", options),
      kithwire.channels.participants.remove("c", "alice", options),
      kithwire.channels.admins.assign("c", "alice", options),
      kithwire.channels.messages.listAll("c", {}, options),
      kithwire.auditEvents.list({}, options),
      kithwire.apiKeys.roll("k", options),
    ];
    expectTypeOf(calls).toBeFunction();
  });

  it("narrow a caught value by guard and by code", () => {
    if (isKithwireError(caught)) expectTypeOf(caught).toExtend<KithwireError>();
    if (isKithwireApiError(caught)) expectTypeOf(caught.status).toBeNumber();
    if (isKithwireError(caught, "channel_full"))
      expectTypeOf(caught).toExtend<KithwireChannelFullError>();
    if (isKithwireError(caught, "timeout"))
      expectTypeOf(caught).toExtend<KithwireTimeoutError>();
    if (isKithwireError(caught, "server_error"))
      expectTypeOf(caught).toExtend<KithwireApiError>();
  });
});
