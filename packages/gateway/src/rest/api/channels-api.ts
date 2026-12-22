import { Schema, Struct } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { ChannelRow } from "../../db/channels";
import { ParticipantRow } from "../../db/participants";
import { Authorization } from "./authorization";
import { BadRequest, ChannelFull, Forbidden, NotFound } from "./rest-errors";
import { CLIENT_ACTIONS } from "@kithwire/chat-core";
import { ChannelStatus } from "../../auth/policy";
import {
  ChannelType,
  NO_QUERY,
  Metadata,
  ParticipantRole,
  text,
  Uuid,
} from "./wire-schemas";

// Participants one creation request may list; the channel's own limit is
// CHANNEL_MAX_MEMBERS.
const MAX_CREATION_PARTICIPANTS = 10;

// A user of the application, by id (grandfathered ids included).
export const NewParticipant = Schema.Struct({
  user_id: text(),
  role: ParticipantRole,
  metadata: Schema.optionalKey(Metadata),
});

export const NewChannel = Schema.Struct({
  type: ChannelType,
  metadata: Schema.optionalKey(Metadata),
  participants: Schema.Array(NewParticipant).check(
    Schema.isBetweenLength(1, MAX_CREATION_PARTICIPANTS),
  ),
});

export const ChannelUpdates = Schema.Struct({
  status: Schema.optionalKey(ChannelStatus),
  metadata: Schema.optionalKey(Metadata),
}).check(Schema.isMinProperties(1));

const ParticipantBody = Schema.Struct({
  ...Struct.pick(ParticipantRow.fields, [
    "user_id",
    "role",
    "metadata",
    "joined_at",
    "left_at",
  ]),
  // The user's profile, as the sender profile on message.new carries it:
  // the nickname (the user id when the user has none) and the avatar when
  // set. Both are absent when the Application has no row for the user.
  nickname: Schema.optionalKey(Schema.String),
  profile_url: Schema.optionalKey(Schema.String),
});

export const ChannelBody = Schema.Struct({
  ...Struct.pick(ChannelRow.fields, [
    "id",
    "type",
    "status",
    "metadata",
    "created_at",
    "updated_at",
  ]),
  participants: Schema.Array(ParticipantBody),
  my_capabilities: Schema.optionalKey(
    Schema.Array(Schema.Literals(CLIENT_ACTIONS)),
  ),
});

const channelId = { channelId: Uuid };
const errors = [BadRequest, Forbidden, NotFound];
const memberErrors = [...errors, ChannelFull];

export class ChannelsApi extends HttpApiGroup.make("channels")
  .add(
    HttpApiEndpoint.post("create", "/channels", {
      query: NO_QUERY,
      payload: NewChannel,
      success: ChannelBody.pipe(HttpApiSchema.status(201)),
      error: [BadRequest, ChannelFull],
    }),
    HttpApiEndpoint.get("get", "/channels/:channelId", {
      query: NO_QUERY,
      params: channelId,
      success: ChannelBody,
      error: errors,
    }),
    HttpApiEndpoint.patch("update", "/channels/:channelId", {
      query: NO_QUERY,
      params: channelId,
      payload: ChannelUpdates,
      success: ChannelBody,
      error: errors,
    }),
    HttpApiEndpoint.post(
      "addParticipant",
      "/channels/:channelId/participants",
      {
        params: channelId,
        query: NO_QUERY,
        payload: NewParticipant,
        success: Schema.Struct({ ok: Schema.Literal(true) }).pipe(
          HttpApiSchema.status(201),
        ),
        error: memberErrors,
      },
    ),
    HttpApiEndpoint.delete(
      "removeParticipant",
      "/channels/:channelId/participants/:userId",
      {
        params: { ...channelId, userId: text() },
        query: NO_QUERY,
        error: errors,
      },
    ),
  )
  .middleware(Authorization) {}
