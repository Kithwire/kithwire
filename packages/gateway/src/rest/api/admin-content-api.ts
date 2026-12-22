import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { AuditActorType, AuditEventRow } from "../../db/admin-audit-log";
import { AttachmentRow } from "../../db/attachments";
import { MessageRow } from "../../db/message-row";
import {
  ADMIN_APPLICATION_PATH,
  ADMIN_ERRORS,
  AdminApplicationId,
} from "./admin-api";
import { AdminAuthorization } from "./admin-authorization";
import { AdminPageQuery, adminPage } from "./admin-pages";
import { PageLimit } from "./messages-api";
import { CursorText, NO_QUERY, text, Uuid, WireIdText } from "./wire-schemas";

// A query flag: `true` or `false`.
const Flag = Schema.Literals(["true", "false"]);

// History as the client API returns it (rest/api/messages-api.ts), except that
// attachments carry no download URL: an Operator or key opens each through the
// attachment URL endpoint, which records the Content read.
export const AdminMessageBody = Schema.Struct({
  ...MessageRow.fields,
  attachments: Schema.Array(AttachmentRow),
});

export const AdminMessagePage = Schema.Struct({
  messages: Schema.Array(AdminMessageBody),
  has_more: Schema.Boolean,
});

export const AttachmentUrlBody = Schema.Struct({
  url: Schema.String,
  expires_at: Schema.Date,
});

const app = AdminApplicationId;
const channelParams = { app, channelId: Uuid };
const channel = `${ADMIN_APPLICATION_PATH}/channels/:channelId`;

// An audit list's filters, as the Application and deployment lists share them.
export const AuditEventsQuery = Schema.Struct({
  ...AdminPageQuery.fields,
  actor_type: Schema.optionalKey(AuditActorType),
  actor_id: Schema.optionalKey(text(128)),
  action: Schema.optionalKey(text(64)),
});

// Message content, its moderation, and the audit log. `messages.read` is a
// Content read, recorded in the audit log (spec "Content reads and audit").
export class AdminContentApi extends HttpApiGroup.make("content")
  .add(
    // Every request is a Content read of the Channel; the same actor's
    // requests within ten minutes record one row.
    HttpApiEndpoint.get("listMessages", `${channel}/messages`, {
      params: channelParams,
      query: Schema.Struct({
        before: Schema.optionalKey(WireIdText),
        after: Schema.optionalKey(CursorText),
        limit: Schema.optionalKey(PageLimit),
      }).check(
        Schema.makeFilter(
          (query) =>
            query.before === undefined ||
            query.after === undefined ||
            "before and after cannot be combined",
        ),
      ),
      success: AdminMessagePage,
      error: ADMIN_ERRORS,
    }),
    // Announced to the Channel through the outbox, like every deletion.
    HttpApiEndpoint.delete("deleteMessage", `${channel}/messages/:messageId`, {
      params: { ...channelParams, messageId: WireIdText },
      query: NO_QUERY,
      error: ADMIN_ERRORS,
    }),
    // A short-lived download URL; every request is a Content read of the
    // attachment, recorded as history's are.
    HttpApiEndpoint.get(
      "attachmentUrl",
      `${channel}/attachments/:attachmentId/url`,
      {
        params: { ...channelParams, attachmentId: WireIdText },
        query: NO_QUERY,
        success: AttachmentUrlBody,
        error: ADMIN_ERRORS,
      },
    ),
    // Newest first. `content_reads=true` lists only Content reads (allowed
    // `messages.read` rows).
    HttpApiEndpoint.get(
      "listAuditEvents",
      `${ADMIN_APPLICATION_PATH}/audit-events`,
      {
        params: { app },
        query: Schema.Struct({
          ...AuditEventsQuery.fields,
          content_reads: Schema.optionalKey(Flag),
        }),
        success: adminPage(AuditEventRow),
        error: ADMIN_ERRORS,
      },
    ),
  )
  .middleware(AdminAuthorization) {}
