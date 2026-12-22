import { AuthorizationSnapshots } from "../../auth/authorization-snapshots";
import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { IdentityRepository } from "../../db/identities";
import { capabilities } from "../../auth/policy";
import { ChannelRepository } from "../../db/channels";
import { ParticipantRepository } from "../../db/participants";
import { RestApi } from "../api/api";
import { CurrentUser, GrantedCapabilities } from "../api/authorization";
import type { ChannelsApi } from "../api/channels-api";
import type { RequestOf } from "../api/request-of";
import { NotFound } from "../api/rest-errors";
import { makeChannelMembers } from "./channel-members";

// The display role of a creator who did not list themselves. Every client
// creator is made channel admin (creatorAdminId in ChannelRepository.create).
const CREATOR_ROLE = "member";

const channelNotFound = () => new NotFound({ error: "Channel not found" });

type Request<Name extends keyof (typeof ChannelsApi)["endpoints"]> = RequestOf<
  typeof ChannelsApi,
  Name
>;

const makeCreate = Effect.gen(function* () {
  const channels = yield* ChannelRepository;
  const identities = yield* IdentityRepository;
  const members = yield* makeChannelMembers;

  return Effect.fn("ChannelsHandlers.create")(function* ({
    payload,
  }: Request<"create">) {
    const { userId, applicationId } = yield* CurrentUser;
    const listed = payload.participants.some((p) => p.user_id === userId);
    const participants = listed
      ? payload.participants
      : [...payload.participants, { user_id: userId, role: CREATOR_ROLE }];
    const created = yield* channels.create(
      payload.type,
      payload.metadata ?? {},
      yield* members.requireMembers(applicationId, participants),
      applicationId,
      userId,
    );
    const app = Option.getOrThrow(yield* identities.application(applicationId));
    return { ...created, my_capabilities: capabilities(app.policy, true) };
  });
});

const makeGet = Effect.gen(function* () {
  const channels = yield* ChannelRepository;

  return Effect.fn("ChannelsHandlers.get")(function* ({
    params,
  }: Request<"get">) {
    const channel = yield* channels.get(params.channelId);
    if (Option.isNone(channel)) return yield* channelNotFound();
    return { ...channel.value, my_capabilities: yield* GrantedCapabilities };
  });
});

const makeUpdate = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const channels = yield* ChannelRepository;

  return Effect.fn("ChannelsHandlers.update")(function* ({
    params,
    payload,
  }: Request<"update">) {
    const channel = yield* channels.update(params.channelId, payload);
    if (Option.isNone(channel)) return yield* channelNotFound();
    snapshots.invalidate(channel.value.application_id, params.channelId);
    return channel.value;
  });
});

const makeAddParticipant = Effect.gen(function* () {
  const members = yield* makeChannelMembers;

  return Effect.fn("ChannelsHandlers.addParticipant")(function* ({
    params,
    payload,
  }: Request<"addParticipant">) {
    const { applicationId } = yield* CurrentUser;
    yield* members.add(applicationId, params.channelId, payload);
    return { ok: true as const };
  });
});

const makeRemoveParticipant = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const participants = yield* ParticipantRepository;

  return Effect.fn("ChannelsHandlers.removeParticipant")(function* ({
    params,
  }: Request<"removeParticipant">) {
    yield* participants.remove(params.channelId, params.userId);
    snapshots.invalidate((yield* CurrentUser).applicationId, params.channelId);
  });
});

export const ChannelsHandlers = HttpApiBuilder.group(
  RestApi,
  "channels",
  (handlers) =>
    Effect.map(
      Effect.all({
        create: makeCreate,
        get: makeGet,
        update: makeUpdate,
        addParticipant: makeAddParticipant,
        removeParticipant: makeRemoveParticipant,
      }),
      (all) => handlers.handleAll(all),
    ),
);
