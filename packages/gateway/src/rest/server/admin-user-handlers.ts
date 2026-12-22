import { AuthorizationSnapshots } from "../../auth/authorization-snapshots";
import { RevokedSessions } from "../../auth/revoked-sessions";
import { Clock, Effect, Option, Redacted } from "effect";
import { isUserId } from "../../auth/identifiers";
import { issueSessionToken } from "../../auth/keys";
import { GatewayConfig } from "../../config";
import { IdentityRepository } from "../../db/identities";
import { SessionRepository } from "../../db/sessions";
import type { RequestOf } from "../api/request-of";
import { BadRequest, Forbidden, NotFound } from "../api/rest-errors";
import type { AdminApi } from "../api/admin-api";
import { CurrentAdmin } from "../api/admin-authorization";
import { auditActor } from "../../auth/admin-access";
import { recordAudit } from "./admin-audit";
import { requireAlso } from "./admin-authorization-layer";
import { UserRateLimits } from "../../rate-limit/user-rate-limits";

type Request<Name extends keyof (typeof AdminApi)["endpoints"]> = RequestOf<
  typeof AdminApi,
  Name
>;

const userNotFound = () => new NotFound({ error: "User not found" });

const makeRequireUser = Effect.gen(function* () {
  const identities = yield* IdentityRepository;
  return Effect.fn("AdminHandlers.requireUser")(function* (
    app: string,
    userId: string,
  ) {
    const user = yield* identities.user(app, userId);
    if (Option.isNone(user)) return yield* userNotFound();
    return user.value;
  });
});

// An id outside the new-user contract may only update an existing user;
// AdminAuthorization refuses one that does not exist.
const makeUpsertUser = Effect.gen(function* () {
  const identities = yield* IdentityRepository;
  const rateLimits = yield* UserRateLimits;
  const write = ({ params, payload }: Request<"upsertUser">) =>
    isUserId(params.userId)
      ? identities.upsertUser(params.app, params.userId, payload)
      : identities.updateUser(params.app, params.userId, payload).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(userNotFound()),
              onSome: Effect.succeed,
            }),
          ),
        );
  // Setting the multiplier changes a quota, which users.write alone does not
  // allow; the audit row records it apart from profile edits, old to new.
  return Effect.fn("AdminHandlers.upsertUser")(function* (
    request: Request<"upsertUser">,
  ) {
    const setsQuota = request.payload.rate_limit_multiplier !== undefined;
    if (setsQuota) yield* requireAlso("users.rate_limits");
    const { user, previousMultiplier } = yield* write(request);
    if (!setsQuota) return user;
    yield* recordAudit({
      changed: {
        rate_limit_multiplier: {
          from: previousMultiplier,
          to: user.rate_limit_multiplier,
        },
      },
    });
    // Other gateways learn of the change from kithwire_users (migration 019).
    rateLimits.invalidate({
      applicationId: user.application_id,
      userId: user.id,
    });
    return user;
  });
});

const makeUserStatus = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const revoked = yield* RevokedSessions;
  const identities = yield* IdentityRepository;
  return Effect.fn("AdminHandlers.userStatus")(function* ({
    params,
    payload,
  }: Request<"userStatus">) {
    const user = yield* identities.userStatus(
      params.app,
      params.userId,
      payload.status,
    );
    if (Option.isNone(user)) return yield* userNotFound();
    if (snapshots.enabled)
      yield* revoked.record({ app: params.app, user_id: params.userId });
    return user.value;
  });
});

const makeIssueSession = Effect.gen(function* () {
  const sessions = yield* SessionRepository;
  const { signingKeys } = yield* GatewayConfig;
  const requireUser = yield* makeRequireUser;
  return Effect.fn("AdminHandlers.issueSession")(function* ({
    params,
    payload,
  }: Request<"issueSession">) {
    yield* requireUser(params.app, params.userId);
    const { actor, application } = yield* CurrentAdmin;
    // sessions.issued_by: who issued it, as the audit names them.
    const issuer = auditActor(actor);
    const now = yield* Clock.currentTimeMillis;
    const requested =
      payload.expires_at ?? now + application.session_ttl_seconds * 1000;
    // Whole seconds: the token's exp claim must equal the stored expiry.
    const expiresAt = Math.floor(requested / 1000) * 1000;
    if (
      expiresAt <= now ||
      requested > now + application.session_max_ttl_seconds * 1000
    )
      return yield* new BadRequest({
        error: "Session expiry is outside application limits",
      });
    const principal = yield* sessions
      .issue(
        params.app,
        params.userId,
        `${issuer.type}:${issuer.id}`,
        expiresAt,
      )
      .pipe(
        Effect.catchTag(
          "InactiveSessionUser",
          () => new Forbidden({ error: "User is disabled" }),
        ),
      );
    yield* recordAudit({ created: { session_id: principal.sessionId } });
    return {
      token: issueSessionToken(
        principal,
        Redacted.value(signingKeys),
        Math.floor(now / 1000),
      ),
      session_id: principal.sessionId,
      expires_at: expiresAt,
    };
  });
});

const makeRevokeUserSessions = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const revoked = yield* RevokedSessions;
  const sessions = yield* SessionRepository;
  const requireUser = yield* makeRequireUser;
  return Effect.fn("AdminHandlers.revokeUserSessions")(function* ({
    params,
  }: Request<"revokeUserSessions">) {
    yield* requireUser(params.app, params.userId);
    yield* sessions.revokeUser(params.app, params.userId);
    if (snapshots.enabled)
      yield* revoked.record({ app: params.app, user_id: params.userId });
    return { ok: true as const };
  });
});

const makeRevokeSession = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const revoked = yield* RevokedSessions;
  const sessions = yield* SessionRepository;
  return Effect.fn("AdminHandlers.revokeSession")(function* ({
    params,
  }: Request<"revokeSession">) {
    if (!(yield* sessions.revoke(params.app, params.sessionId)))
      return yield* new NotFound({ error: "Session not found" });
    if (snapshots.enabled) yield* revoked.record({ sid: params.sessionId });
  });
});

// Users and their sessions, as the Admin API manages them.
export const adminUserHandlers = Effect.all({
  upsertUser: makeUpsertUser,
  userStatus: makeUserStatus,
  issueSession: makeIssueSession,
  revokeUserSessions: makeRevokeUserSessions,
  revokeSession: makeRevokeSession,
});
