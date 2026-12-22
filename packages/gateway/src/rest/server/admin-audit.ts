import { Context, Effect } from "effect";
import { type AdminActor, auditActor } from "../../auth/admin-access";
import type { AdminAction } from "../../auth/admin-actions";
import { isApplicationId } from "../../auth/identifiers";
import { type AuditDecision, AdminAuditLog } from "../../db/admin-audit-log";
import { logFailureCause } from "../../observability/failure-cause";
import { type AdminCall, MAX_ADMIN_PATH_LENGTH } from "./admin-request";

// The identifiers of a call that are safe to record: attacker-controlled
// values that break their contract are recorded as null.
const recorded = (call: AdminCall) => ({
  applicationId:
    call.app !== undefined && isApplicationId(call.app) ? call.app : null,
  path: call.path.slice(0, MAX_ADMIN_PATH_LENGTH),
});

// Reads and metadata reads are not audited once admitted (spec
// 2026-10-12-console, "Content reads and audit").
export const isMutation = (call: AdminCall) =>
  call.method !== "GET" && call.method !== "HEAD";

// A rejection before the caller proved who it is: bounded in the log, never
// in the durable audit table.
export const logRejected = (call: AdminCall, reason: string) => {
  const { applicationId, path } = recorded(call);
  return Effect.logWarning("Admin authentication rejected").pipe(
    Effect.annotateLogs({
      reason,
      applicationId,
      action: call.action,
      path,
      method: call.method,
      suppliedRequestId: call.requestId ?? null,
    }),
  );
};

// What a row records beyond the call itself: the id of what a mutation
// created, the Application the row is filed under when it is not the
// path's (null: the deployment's log), the action it records when the request
// needed one beyond its endpoint's, and what that action changed, old to new.
export interface AuditDetails {
  readonly created?: Readonly<Record<string, string>>;
  readonly applicationId?: string | null;
  readonly action?: AdminAction;
  readonly changed?: Readonly<
    Record<string, { readonly from: unknown; readonly to: unknown }>
  >;
}

export type AdminAudit = (
  call: AdminCall,
  actor: AdminActor,
  decision: AuditDecision,
  details?: AuditDetails,
) => Effect.Effect<void>;

// Where a handler reports what the row records beyond the call (recordAudit);
// auditOutcome provides one per audited mutation. Elsewhere it is a no-op.
const CreatedResource = Context.Reference<(details: AuditDetails) => void>(
  "@kithwire/gateway/rest/server/CreatedResource",
  { defaultValue: () => () => {} },
);

// Adds to what the mutation's audit row records: the created resource's id
// to its target, e.g. `{ operator_id }`; `applicationId` files the row under
// that Application; `action` and `changed` record a further action and what
// it changed. Each report adds to the earlier ones.
export const recordAudit = (details: AuditDetails) =>
  Effect.gen(function* () {
    (yield* CreatedResource)(details);
  });

// Records a decision about an authenticated actor. A failed audit write is
// logged, never the answer: the action may be committed.
export const makeAudit = Effect.gen(function* () {
  const auditLog = yield* AdminAuditLog;
  const audit: AdminAudit = (call, actor, decision, details = {}) => {
    const { applicationId, path } = recorded(call);
    const { type, id } = auditActor(actor);
    return auditLog
      .record({
        actorType: type,
        actorId: id,
        applicationId:
          details.applicationId === undefined
            ? applicationId
            : details.applicationId,
        action: details.action ?? call.action,
        target: {
          path,
          method: call.method,
          ...details.created,
          ...details.changed,
        },
        decision,
        requestId: call.requestId ?? null,
      })
      .pipe(
        Effect.catchCause((cause) =>
          logFailureCause("Admin audit write failed", cause, "Error"),
        ),
      );
  };
  return audit;
});

// Audits an admitted mutation with its outcome once the handler answers,
// with what the handler reported creating.
export const auditOutcome = <A extends { readonly status: number }, E, R>(
  audit: AdminAudit,
  call: AdminCall,
  actor: AdminActor,
  response: Effect.Effect<A, E, R>,
) =>
  isMutation(call)
    ? Effect.suspend(() => {
        let details: AuditDetails = {};
        return response.pipe(
          Effect.provideService(CreatedResource, (reported) => {
            details = { ...details, ...reported };
          }),
          Effect.onExit((exit) =>
            audit(
              call,
              actor,
              exit._tag === "Success" && exit.value.status < 400
                ? "allow"
                : "deny",
              details,
            ),
          ),
        );
      })
    : response;
