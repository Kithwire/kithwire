import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { HttpApiError } from "effect/http-api";
import { Access, type AccessTarget } from "../../auth/access";
import type { ClientAction } from "@kithwire/chat-core";
import type { SessionPrincipal } from "../../auth/policy";
import { type AuthDenied, SessionAuth } from "../../auth/session-auth";
import { wireId } from "../../validation/schemas";
import {
  Authentication,
  Authorization,
  CurrentUser,
  GrantedCapabilities,
} from "../api/authorization";
import type { ChannelsApi } from "../api/channels-api";
import type { MessagesApi } from "../api/messages-api";
import type { ReadReceiptsApi } from "../api/read-receipts-api";
import { Forbidden, NotFound, Unauthorized } from "../api/rest-errors";
import { Uuid, WireIdText } from "../api/wire-schemas";
import type { SearchApi } from "../api/search-api";
import type { UploadsApi } from "../api/uploads-api";

type EndpointActions<Group extends { readonly endpoints: object }> = Record<
  keyof Group["endpoints"],
  ClientAction
>;

// The action every endpoint behind Authorization needs; a group or endpoint
// missing here does not compile.
const ACTIONS = {
  channels: {
    list: "channel.list",
    create: "channel.create",
    unreadSummary: "channel.list",
    get: "channel.read",
    update: "channel.update",
    addParticipant: "member.add",
    removeParticipant: "member.remove",
  },
  messages: {
    list: "channel.read",
    send: "message.send",
    edit: "message.update_own",
    remove: "message.delete_own",
  },
  uploads: { presign: "message.send" },
  search: { messages: "channel.read" },
  readReceipts: { list: "channel.read", mark: "channel.read" },
} as const satisfies {
  channels: EndpointActions<typeof ChannelsApi>;
  messages: EndpointActions<typeof MessagesApi>;
  uploads: EndpointActions<typeof UploadsApi>;
  search: EndpointActions<typeof SearchApi>;
  readReceipts: EndpointActions<typeof ReadReceiptsApi>;
};

const ACTION_LOOKUP: Readonly<
  Record<string, Readonly<Record<string, ClientAction>>>
> = ACTIONS;

// The route parameters Authorization reads. Endpoints declare them with the
// same schemas (rest/api/wire-schemas.ts), and their handlers decode them again.
const RouteTarget = Schema.Struct({
  channelId: Schema.optional(Uuid),
  messageId: Schema.optional(WireIdText),
  userId: Schema.optional(Schema.String),
});

const routeTarget = Effect.gen(function* () {
  const { params } = yield* HttpRouter.RouteContext;
  const { channelId, messageId, userId } =
    yield* HttpApiError.HttpApiSchemaError.wrap(
      "Params",
      Schema.decodeUnknownEffect(RouteTarget)(params),
    ).pipe(Effect.orDie);
  const target: AccessTarget =
    channelId === undefined
      ? { kind: "application" }
      : messageId === undefined
        ? { kind: "channel", channelId }
        : { kind: "message", channelId, messageId: wireId(messageId) };
  return { target, userId };
});

// The action a request needs. Leaving a channel is removing oneself from it.
const requiredAction = Effect.fn("Authorization.requiredAction")(function* (
  group: string,
  endpoint: string,
  principal: SessionPrincipal,
  memberId: string | undefined,
) {
  if (
    group === "channels" &&
    endpoint === "removeParticipant" &&
    memberId === principal.userId
  )
    return "member.leave" as const;
  const action = ACTION_LOOKUP[group]?.[endpoint];
  if (action === undefined)
    return yield* Effect.die(
      new Error(`No action for ${group}.${endpoint} in ACTIONS`),
    );
  return action;
});

export const refusalOf = (denied: AuthDenied) =>
  denied.status === 401
    ? new Unauthorized({ error: denied.reason })
    : denied.status === 404
      ? new NotFound({ error: denied.reason })
      : new Forbidden({ error: denied.reason });

export const AuthenticationLayer = Layer.effect(
  Authentication,
  Effect.gen(function* () {
    const auth = yield* SessionAuth;
    return Authentication.of({
      bearer: Effect.fn("Authentication.bearer")(function* (
        httpEffect,
        { credential },
      ) {
        const principal = yield* auth
          .verify(Redacted.value(credential))
          .pipe(Effect.mapError(refusalOf));
        return yield* Effect.provideService(httpEffect, CurrentUser, principal);
      }),
    });
  }),
);

export const AuthorizationLayer = Layer.effect(
  Authorization,
  Effect.gen(function* () {
    const auth = yield* SessionAuth;
    const access = yield* Access;
    return Authorization.of({
      bearer: Effect.fn("Authorization.bearer")(function* (
        httpEffect,
        { credential, endpoint, group },
      ) {
        // Access.require checks the session in Postgres.
        const principal = yield* auth
          .decode(Redacted.value(credential))
          .pipe(Effect.mapError(refusalOf));
        const { target, userId } = yield* routeTarget;
        const action = yield* requiredAction(
          group.identifier,
          endpoint.identifier,
          principal,
          userId,
        );
        const granted = yield* access
          .require(principal, action, target)
          .pipe(Effect.mapError(refusalOf));
        return yield* httpEffect.pipe(
          Effect.provideService(CurrentUser, principal),
          Effect.provideService(GrantedCapabilities, granted),
        );
      }),
    });
  }),
);
