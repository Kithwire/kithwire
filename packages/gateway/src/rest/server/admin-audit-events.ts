import { Effect } from "effect";
import {
  AdminAuditLog,
  type AuditActorType,
  CONTENT_READ_ACTION,
} from "../../db/admin-audit-log";
import { WIRE_ID_PATTERN } from "../../validation/schemas";
import { ADMIN_PAGE_DEFAULT } from "../api/admin-pages";
import { nextTimeCursor, readTimeCursor } from "./admin-cursors";

// An audit row id a cursor may carry: a safe integer, as the list's query
// binds it. A cursor holding any other id is one this gateway did not write.
const AUDIT_ID = new RegExp(WIRE_ID_PATTERN);
const isAuditId = (id: string) => AUDIT_ID.test(id);

export interface AuditEventsQuery {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  readonly actor_type?: AuditActorType | undefined;
  readonly actor_id?: string | undefined;
  readonly action?: string | undefined;
  // Only Content reads: the allowed `messages.read` rows.
  readonly content_reads?: "true" | "false" | undefined;
}

// One page of an Application's audit log, or with `app` null the
// deployment's (rows of no Application), newest first.
export const makeListAuditEvents = Effect.gen(function* () {
  const auditLog = yield* AdminAuditLog;
  return Effect.fn("AuditEvents.list")(function* (
    app: string | null,
    query: AuditEventsQuery,
  ) {
    const after = yield* readTimeCursor(query.cursor, isAuditId);
    const contentReads = query.content_reads === "true";
    // Content reads of another action: nothing matches.
    if (
      contentReads &&
      query.action !== undefined &&
      query.action !== CONTENT_READ_ACTION
    )
      return { items: [], next_cursor: null };
    const page = yield* auditLog.list(
      app,
      {
        actorType: query.actor_type,
        actorId: query.actor_id,
        action: contentReads ? CONTENT_READ_ACTION : query.action,
        decision: contentReads ? "allow" : undefined,
      },
      after,
      query.limit ?? ADMIN_PAGE_DEFAULT,
    );
    return { items: page.events, next_cursor: nextTimeCursor(page.next) };
  });
});
