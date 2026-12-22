import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import {
  ChannelBody,
  ChannelUpdates,
  NewChannel,
  NewParticipant,
} from "./channels-api";
import { RateLimitMultiplier, UserRow, UserStatus } from "../../db/identities";
import { Policy } from "../../auth/policy";
import { APPLICATION_ID } from "../../auth/identifiers";
import { AdminAuthorization } from "./admin-authorization";
import {
  BadRequest,
  ChannelFull,
  Forbidden,
  NotFound,
  Unauthorized,
} from "./rest-errors";
import { Metadata, NO_QUERY, text, Uuid } from "./wire-schemas";

// The Admin API: `/admin/v1/applications/:app/...`, called with an
// API key's grants.
export const ADMIN_APPLICATION_PATH = "/admin/v1/applications/:app";

export const AdminApplicationId = Schema.String.check(
  Schema.isPattern(APPLICATION_ID),
);
// These are references to scoped users, including grandfathered external IDs.
// New identity creation remains restricted in admin authorization/handlers.
const user = text(128);
const app = AdminApplicationId;
const appParams = { app };
const userParams = { app, userId: user };
const channelParams = { app, channelId: Uuid };
const memberParams = { ...channelParams, userId: user };
const base = ADMIN_APPLICATION_PATH;
const members = `${base}/channels/:channelId/participants`;
export const ADMIN_ERRORS = [BadRequest, Forbidden, NotFound, Unauthorized];
const memberErrors = [...ADMIN_ERRORS, ChannelFull];
const errors = ADMIN_ERRORS;
const ok = Schema.Struct({ ok: Schema.Literal(true) });

// An updated Channel with its members and, as the Admin API's Channel reads
// show it, when its newest Message was created (null without Messages).
const UpdatedChannel = Schema.Struct({
  ...ChannelBody.fields,
  last_message_at: Schema.NullOr(Schema.Date),
});

// Users, their sessions, Channels, members, Channel admins and the policy.
export class AdminApi extends HttpApiGroup.make("admin")
  .add(
    HttpApiEndpoint.put("upsertUser", `${base}/users/:userId`, {
      params: userParams,
      query: NO_QUERY,
      payload: Schema.Struct({
        nickname: Schema.optionalKey(text()),
        profile_url: Schema.optionalKey(text(2048)),
        metadata: Schema.optionalKey(Metadata),
        // Multiplies every per-User rate limit; 1 restores the configured ones.
        rate_limit_multiplier: Schema.optionalKey(RateLimitMultiplier),
      }),
      success: UserRow,
      error: errors,
    }),
    HttpApiEndpoint.patch("userStatus", `${base}/users/:userId`, {
      params: userParams,
      query: NO_QUERY,
      payload: Schema.Struct({ status: UserStatus }),
      success: UserRow,
      error: errors,
    }),
    HttpApiEndpoint.post(
      "issueSession",
      `${base}/users/:userId/session-tokens`,
      {
        params: userParams,
        query: NO_QUERY,
        payload: Schema.Struct({ expires_at: Schema.optionalKey(Schema.Int) }),
        success: Schema.Struct({
          token: Schema.String,
          session_id: Uuid,
          expires_at: Schema.Int,
        }),
        error: errors,
      },
    ),
    HttpApiEndpoint.post(
      "revokeUserSessions",
      `${base}/users/:userId/session-tokens/revoke`,
      {
        params: userParams,
        query: NO_QUERY,
        payload: NO_QUERY,
        success: ok,
        error: errors,
      },
    ),
    HttpApiEndpoint.delete("revokeSession", `${base}/sessions/:sessionId`, {
      params: { app, sessionId: Uuid },
      query: NO_QUERY,
      error: errors,
    }),
    HttpApiEndpoint.post("createChannel", `${base}/channels`, {
      params: appParams,
      query: NO_QUERY,
      payload: NewChannel,
      success: ChannelBody.pipe(HttpApiSchema.status(201)),
      error: memberErrors,
    }),
    HttpApiEndpoint.patch("updateChannel", `${base}/channels/:channelId`, {
      params: channelParams,
      query: NO_QUERY,
      payload: ChannelUpdates,
      success: UpdatedChannel,
      error: errors,
    }),
    HttpApiEndpoint.post("addMember", members, {
      params: channelParams,
      query: NO_QUERY,
      payload: NewParticipant,
      success: ok.pipe(HttpApiSchema.status(201)),
      error: memberErrors,
    }),
    HttpApiEndpoint.delete("removeMember", `${members}/:userId`, {
      params: memberParams,
      query: NO_QUERY,
      error: errors,
    }),
    HttpApiEndpoint.put(
      "assignAdmin",
      `${base}/channels/:channelId/admins/:userId`,
      { params: memberParams, query: NO_QUERY, success: ok, error: errors },
    ),
    HttpApiEndpoint.delete(
      "removeAdmin",
      `${base}/channels/:channelId/admins/:userId`,
      { params: memberParams, query: NO_QUERY, error: errors },
    ),
    HttpApiEndpoint.get("getPolicy", `${base}/policy`, {
      params: appParams,
      query: NO_QUERY,
      success: Policy,
      error: errors,
    }),
    HttpApiEndpoint.put("putPolicy", `${base}/policy`, {
      params: appParams,
      query: NO_QUERY,
      payload: Policy,
      success: Policy,
      error: errors,
    }),
  )
  .middleware(AdminAuthorization) {}
