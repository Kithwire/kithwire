import type { ClientFrame } from "@kithwire/chat-core";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { Access } from "../src/auth/access";
import {
  authorize,
  type Policy,
  type PolicyResource,
} from "../src/auth/policy";
import { AuthDenied } from "../src/auth/session-auth";
import type { Connection } from "../src/ws/connection";
import { makeFrameDispatcher } from "../src/ws/frame-dispatcher";
import { FrameHandlers } from "../src/ws/frame-handlers";
import {
  AuthenticationFailed,
  NotParticipant,
  errorFrame,
} from "../src/ws/protocol-errors";

// Handlers that only record what reached them; the production dispatcher
// decides which failures reach the caller and whether a frame is handled.
const reached: ClientFrame[] = [];
const record = (_connection: Connection, frame: ClientFrame) =>
  Effect.sync(() => {
    reached.push(frame);
  });
const recordingHandlers = FrameHandlers.of({
  "message.send": record,
  "message.update": record,
  "message.delete": record,
  "typing.start": record,
  "typing.stop": record,
  "stream.update": record,
  "stream.end": record,
  "card.action": record,
  "read.update": record,
  "sync.request": record,
});

afterEach(() => {
  reached.length = 0;
});

const channelId = "aaaaaaaa-0000-4000-8000-000000000001";
const streamId = "aaaaaaaa-0000-4000-8000-000000000002";
const frames = [
  { type: "read.update", channel_id: channelId, last_read_msg_id: 1 },
  { type: "typing.start", channel_id: channelId },
  { type: "typing.stop", channel_id: channelId },
  {
    type: "stream.update",
    channel_id: channelId,
    stream_id: streamId,
    kind: "text",
    text: "Snapshot",
  },
  {
    type: "stream.end",
    channel_id: channelId,
    stream_id: streamId,
    status: "cancelled",
  },
] satisfies ClientFrame[];

const referencedFrames = [
  ...frames
    .filter(
      (frame) => frame.type === "stream.update" || frame.type === "stream.end",
    )
    .map((frame) => ({ ...frame, ref: "live-frame-ref" })),
  {
    type: "card.action",
    channel_id: channelId,
    message_id: 1,
    action: "confirm",
    data: {},
    ref: "card-ref",
  },
] satisfies ClientFrame[];

const connection: Connection = {
  id: "test-connection",
  userId: "reader",
  principal: {
    applicationId: "test-app",
    userId: "reader",
    sessionId: "test-session",
    expiresAt: Number.MAX_SAFE_INTEGER,
  },
  send: () => Effect.void,
  sendEncoded: () => Effect.void,
  close: () => Effect.void,
};

const unexpected = () => Effect.die("Unexpected access method");

function dispatch(
  frame: ClientFrame,
  denial?: AuthDenied,
  resource?: Pick<PolicyResource, "policy" | "status" | "activeSession">,
) {
  const access = Access.of({
    require: (principal, action) => {
      if (denial) return Effect.fail(denial);
      if (resource) {
        const decision = authorize(principal, action, {
          ...resource,
          applicationId: principal.applicationId,
          exists: true,
          isMember: true,
          isAdmin: false,
        });
        if (!decision.allowed) return Effect.fail(new AuthDenied(decision));
      }
      return Effect.succeed(["channel.read"] as const);
    },
    delivery: unexpected,
  });
  return Effect.gen(function* () {
    const authorize = yield* makeFrameDispatcher;
    yield* authorize(connection, frame);
  }).pipe(
    Effect.provideService(Access, access),
    Effect.provideService(FrameHandlers, recordingHandlers),
  );
}

describe("silent frame authorization boundary", () => {
  it.each(frames)(
    "$type propagates an inactive-session failure",
    async (frame) => {
      const error = await Effect.runPromise(
        dispatch(
          frame,
          new AuthDenied({ status: 401, reason: "Inactive session" }),
        ).pipe(Effect.flip),
      );
      expect(error).toBeInstanceOf(AuthenticationFailed);
      expect(errorFrame(error)).toMatchObject({
        type: "error",
        code: 4001,
        message: "Inactive session",
      });
      expect(reached).toEqual([]);
    },
  );

  it.each(frames.filter((frame) => frame.type !== "read.update"))(
    "$type silently drops a ref-less policy denial",
    async (frame) => {
      await Effect.runPromise(
        dispatch(
          frame,
          new AuthDenied({ status: 403, reason: "Action denied by policy" }),
        ),
      );
      expect(reached).toEqual([]);
    },
  );

  it("preserves a read receipt's policy refusal without a ref", async () => {
    const error = await Effect.runPromise(
      dispatch(
        frames[0]!,
        new AuthDenied({
          status: 403,
          reason: "Action denied by policy",
        }),
      ).pipe(Effect.flip),
    );
    expect(errorFrame(error)).toMatchObject({
      type: "error",
      code: 4003,
      message: "Action denied by policy",
    });
    expect(reached).toEqual([]);
  });

  it.each(referencedFrames)(
    "$type preserves a referenced policy denial",
    async (frame) => {
      const error = await Effect.runPromise(
        dispatch(
          frame,
          new AuthDenied({ status: 403, reason: "Action denied by policy" }),
        ).pipe(Effect.flip),
      );
      expect(error).toBeInstanceOf(NotParticipant);
      expect(errorFrame(error)).toMatchObject({
        type: "error",
        code: 4003,
        message: "Action denied by policy",
        ref: frame.ref,
      });
      expect(reached).toEqual([]);
    },
  );

  it.each(["ended", "read-only"] as const)(
    "%s channels drop live writes while preserving permitted cleanup",
    async (kind) => {
      const policy: Policy = {
        preset: "server_managed",
        ...(kind === "read-only" ? { deny: { member: ["message.send"] } } : {}),
      };
      const resource = {
        policy,
        status: kind === "ended" ? ("ended" as const) : ("active" as const),
        activeSession: true,
      };
      for (const frame of frames)
        await Effect.runPromise(dispatch(frame, undefined, resource));
      expect(reached.map((frame) => frame.type)).toEqual([
        "read.update",
        "typing.stop",
        "stream.end",
      ]);
      const writes = referencedFrames.filter(
        (frame) => frame.type !== "stream.end",
      );
      for (const frame of writes) {
        const error = await Effect.runPromise(
          dispatch(frame, undefined, resource).pipe(Effect.flip),
        );
        expect(errorFrame(error)).toMatchObject({ code: 4003, ref: frame.ref });
      }
      // stream.end is cleanup and is authorized by channel.read.
      const cleanup = referencedFrames.filter(
        (frame) => frame.type === "stream.end",
      );
      for (const frame of cleanup)
        await Effect.runPromise(dispatch(frame, undefined, resource));
      expect(reached.slice(3)).toEqual(cleanup);
    },
  );

  it.each(frames)(
    "$type keeps suspension-style denials visible",
    async (frame) => {
      const error = await Effect.runPromise(
        dispatch(
          frame,
          new AuthDenied({ status: 403, reason: "User suspended" }),
        ).pipe(Effect.flip),
      );
      expect(errorFrame(error)).toMatchObject({
        code: 4003,
        message: "User suspended",
      });
      expect(reached).toEqual([]);
    },
  );

  it.each(frames)(
    "$type silently drops an exact nonmember denial",
    async (frame) => {
      await Effect.runPromise(
        dispatch(
          frame,
          new AuthDenied({ status: 403, reason: "Not a participant" }),
        ),
      );
      expect(reached).toEqual([]);
    },
  );

  it.each(frames)(
    "$type silently drops unknown or cross-application resources",
    async (frame) => {
      await Effect.runPromise(
        dispatch(
          frame,
          new AuthDenied({ status: 404, reason: "Channel not found" }),
        ),
      );
      expect(reached).toEqual([]);
    },
  );

  it.each(frames)(
    "$type reaches its handler when authorized",
    async (frame) => {
      await Effect.runPromise(dispatch(frame));
      expect(reached).toEqual([frame]);
    },
  );

  it("keeps a nonmember message.send refusal visible with its ref", async () => {
    const error = await Effect.runPromise(
      dispatch(
        {
          type: "message.send",
          channel_id: channelId,
          client_msg_id: streamId,
          msg_type: "text",
          content: "Cannot send",
          ref: "message-ref",
        },
        new AuthDenied({ status: 403, reason: "Not a participant" }),
      ).pipe(Effect.flip),
    );
    expect(errorFrame(error)).toEqual({
      type: "error",
      ref: "message-ref",
      code: 4003,
      message: "Not a participant",
    });
    expect(reached).toEqual([]);
  });

  it("does not silently drop a 401 even if its reason matches the nonmember text", async () => {
    const error = await Effect.runPromise(
      dispatch(
        frames[0]!,
        new AuthDenied({ status: 401, reason: "Not a participant" }),
      ).pipe(Effect.flip),
    );
    expect(error).toBeInstanceOf(AuthenticationFailed);
    expect(errorFrame(error)).toMatchObject({
      code: 4001,
      message: "Not a participant",
    });
    expect(reached).toEqual([]);
  });
});
