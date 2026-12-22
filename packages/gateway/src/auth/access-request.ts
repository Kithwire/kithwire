import type { ClientAction } from "@kithwire/chat-core";
import { Clock, Effect, Option } from "effect";
import { MessageRepository } from "../db/messages";
import { SessionRepository } from "../db/sessions";
import {
  AuthorizationSnapshots,
  type ChannelAuthority,
} from "./authorization-snapshots";
import {
  actionOnMessage,
  authorize,
  capabilities,
  type Policy,
  type PolicyResource,
  type SessionPrincipal,
} from "./policy";
import { AuthorizationChanged } from "./generation-cache";
import { RevokedSessions } from "./revoked-sessions";
import { AuthDenied } from "./session-auth";

const denied = (status: AuthDenied["status"], reason: string) =>
  new AuthDenied({ status, reason });

// What the policy decision needs to know about the principal's request.
const policyResource = (
  principal: SessionPrincipal,
  policy: Policy,
  channel: ChannelAuthority | undefined,
  ownerId: string | undefined,
): PolicyResource => {
  const member = channel?.participants.find(
    (p) => p.user_id === principal.userId,
  );
  return {
    applicationId: principal.applicationId,
    policy,
    activeSession: true,
    exists: true,
    isMember: member !== undefined,
    isAdmin: member?.is_admin ?? false,
    ...(ownerId === undefined ? {} : { ownerId }),
    ...(channel === undefined ? {} : { status: channel.status }),
  };
};

// The channel and the message a request names, or why it may not name them.
const makeSubjects = Effect.gen(function* () {
  const messages = yield* MessageRepository;

  // Who sent a message of the channel.
  const senderOf = Effect.fnUntraced(function* (
    messageId: number,
    channelId: string | undefined,
  ) {
    const message = yield* messages.getById(messageId);
    if (Option.isNone(message) || message.value.channel_id !== channelId)
      return yield* denied(404, "Message not found");
    return message.value.sender_id;
  });

  return { senderOf };
});

// What a request acts on: the application itself, a channel, or a message of
// a channel.
export type AccessTarget =
  | { readonly kind: "application" }
  | { readonly kind: "channel"; readonly channelId: string }
  | {
      readonly kind: "message";
      readonly channelId: string;
      readonly messageId: number;
    };

const makePrincipalCheck = Effect.gen(function* () {
  const sessions = yield* SessionRepository;
  const snapshots = yield* AuthorizationSnapshots;
  const revoked = yield* RevokedSessions;
  const locallyActive = Effect.fnUntraced(function* (
    principal: SessionPrincipal,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (
      principal.expiresAt <= now ||
      (snapshots.enabled && revoked.isRevoked(principal))
    )
      return yield* denied(401, "Inactive session");
    return now;
  });
  return {
    locallyActive,
    require: Effect.fnUntraced(function* (principal: SessionPrincipal) {
      const now = yield* snapshots.enabled
        ? locallyActive(principal)
        : Clock.currentTimeMillis;
      if (snapshots.enabled && !revoked.needsRead(principal)) return;
      if (!(yield* sessions.active(principal, now)))
        return yield* denied(401, "Inactive session");
    }),
  };
});

interface AuthorityReads<E> {
  application(id: string): Effect.Effect<Option.Option<Policy>, E>;
  channel(id: string): Effect.Effect<Option.Option<ChannelAuthority>, E>;
}

const channelOf = <E>(
  reads: AuthorityReads<E>,
  principal: SessionPrincipal,
  id: string,
) =>
  reads
    .channel(id)
    .pipe(
      Effect.flatMap((channel) =>
        Option.isSome(channel) &&
        channel.value.application_id === principal.applicationId
          ? Effect.succeed(channel.value)
          : denied(404, "Channel not found"),
      ),
    );

const requirePolicy = (
  principal: SessionPrincipal,
  action: ClientAction,
  resource: PolicyResource,
  ownerId?: string,
) => {
  const decision = authorize(
    principal,
    ownerId === undefined
      ? action
      : actionOnMessage(action, ownerId, principal.userId),
    resource,
  );
  return decision.allowed
    ? Effect.void
    : denied(decision.status, decision.reason);
};

const makeDecision = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const session = yield* makePrincipalCheck;
  const { senderOf } = yield* makeSubjects;
  return <E>(reads: AuthorityReads<E>) =>
    Effect.fnUntraced(function* (
      principal: SessionPrincipal,
      action: ClientAction,
      target: AccessTarget,
    ) {
      yield* session.require(principal);
      const policy = yield* reads.application(principal.applicationId);
      if (Option.isNone(policy))
        return yield* denied(401, "Unknown application");
      const channel =
        target.kind === "application"
          ? undefined
          : yield* channelOf(reads, principal, target.channelId);
      const ownerId =
        target.kind === "message"
          ? yield* senderOf(target.messageId, target.channelId)
          : undefined;
      const resource = policyResource(
        principal,
        policy.value,
        channel,
        ownerId,
      );
      yield* requirePolicy(principal, action, resource, ownerId);
      if (snapshots.enabled) yield* session.locallyActive(principal);
      return capabilities(policy.value, resource.isAdmin, resource.status);
    });
});

export const makeRequire = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const decide = yield* makeDecision;
  const cached = decide(snapshots);
  const fresh = decide(snapshots.uncached);
  const attempt = Effect.fnUntraced(function* (
    principal: SessionPrincipal,
    action: ClientAction,
    target: AccessTarget,
  ) {
    const current = snapshots.capture(
      principal.applicationId,
      target.kind === "application" ? undefined : target.channelId,
    );
    const result = yield* cached(principal, action, target).pipe(
      Effect.catchTag("AuthDenied", (error) =>
        Effect.fail(current() ? error : new AuthorizationChanged()),
      ),
    );
    if (!current()) return yield* new AuthorizationChanged();
    return result;
  });
  return (
    principal: SessionPrincipal,
    action: ClientAction,
    target: AccessTarget,
  ) =>
    attempt(principal, action, target).pipe(
      // A retry reads after invalidation without publishing snapshots, matching
      // the persisted path's guarantee even during repeated notifications.
      Effect.catchTag("AuthorizationChanged", () =>
        fresh(principal, action, target),
      ),
    );
});
