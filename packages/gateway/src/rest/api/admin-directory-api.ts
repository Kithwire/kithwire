import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ChannelStatus } from "../../auth/policy";
import { UserRow, UserStatus } from "../../db/identities";
import {
  ADMIN_APPLICATION_PATH,
  ADMIN_ERRORS,
  AdminApplicationId,
} from "./admin-api";
import { AdminAuthorization } from "./admin-authorization";
import { AdminPageQuery, adminPage } from "./admin-pages";
import { ChannelType, NO_QUERY, text, Uuid } from "./wire-schemas";

// A Channel as the Admin API shows it: `last_message_at` is when its newest
// Message was created, null when it has none.
export const AdminChannelBody = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  status: ChannelStatus,
  metadata: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  created_at: Schema.Date,
  updated_at: Schema.Date,
  last_message_at: Schema.NullOr(Schema.Date),
});

// A current member of a Channel; `left_at` is always null in this list.
export const AdminParticipantBody = Schema.Struct({
  user_id: Schema.String,
  role: Schema.String,
  metadata: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  is_admin: Schema.Boolean,
  joined_at: Schema.Date,
  left_at: Schema.NullOr(Schema.Date),
});

// Never the token, which Kithwire does not store.
export const SessionBody = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  user_id: Schema.String,
  issued_by: Schema.NullOr(Schema.String),
  created_at: Schema.Date,
  expires_at: Schema.Date,
  revoked_at: Schema.NullOr(Schema.Date),
});

export const ChannelSort = Schema.Literals(["last_activity", "created"]);

const app = AdminApplicationId;
// References to existing users, grandfathered ids included (as admin-api.ts).
const userParams = { app, userId: text(128) };
const channelParams = { app, channelId: Uuid };
const base = ADMIN_APPLICATION_PATH;

// What the Console lists and opens: Users, their Sessions, Channels and their
// members. Reads only; none is audited (spec "Content reads and audit").
export class AdminDirectoryApi extends HttpApiGroup.make("directory")
  .add(
    HttpApiEndpoint.get("listUsers", `${base}/users`, {
      params: { app },
      // `q`: a case-insensitive prefix of the id or the nickname.
      query: Schema.Struct({
        ...AdminPageQuery.fields,
        q: Schema.optionalKey(text(128)),
        status: Schema.optionalKey(UserStatus),
      }),
      success: adminPage(UserRow),
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.get("getUser", `${base}/users/:userId`, {
      params: userParams,
      query: NO_QUERY,
      success: UserRow,
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.get("listSessions", `${base}/users/:userId/sessions`, {
      params: userParams,
      query: AdminPageQuery,
      success: adminPage(SessionBody),
      error: ADMIN_ERRORS,
    }),
    // Most recently active first by default; Channels without Messages last.
    HttpApiEndpoint.get("listChannels", `${base}/channels`, {
      params: { app },
      query: Schema.Struct({
        ...AdminPageQuery.fields,
        type: Schema.optionalKey(ChannelType),
        status: Schema.optionalKey(ChannelStatus),
        sort: Schema.optionalKey(ChannelSort),
      }),
      success: adminPage(AdminChannelBody),
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.get("getChannel", `${base}/channels/:channelId`, {
      params: channelParams,
      query: NO_QUERY,
      success: AdminChannelBody,
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.get(
      "listParticipants",
      `${base}/channels/:channelId/participants`,
      {
        params: channelParams,
        query: AdminPageQuery,
        success: adminPage(AdminParticipantBody),
        error: ADMIN_ERRORS,
      },
    ),
  )
  .middleware(AdminAuthorization) {}
