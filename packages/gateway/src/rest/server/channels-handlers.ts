import { AuthorizationSnapshots } from "../../auth/authorization-snapshots";
import { CHANNEL_LIST_PAGE_DEFAULT } from "@kithwire/chat-core";
import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { isUuid } from "../../auth/identifiers";
import { IdentityRepository } from "../../db/identities";
import { capabilities, type Policy } from "../../auth/policy";
import type { ChannelReadScope } from "../../db/channel-inbox";
import { ChannelRepository } from "../../db/channels";
import { ParticipantRepository } from "../../db/participants";
import { RestApi } from "../api/api";
import { CurrentUser, GrantedCapabilities } from "../api/authorization";
import type { ChannelsApi } from "../api/channels-api";
import type { RequestOf } from "../api/request-of";
import { Forbidden, NotFound, Unauthorized } from "../api/rest-errors";
import { nextTimeCursor, readTimeCursor } from "./admin-cursors";
import { makeChannelMembers } from "./channel-members";

// The display role of a creator who did not list themselves. Every client
// creator is made channel admin (creatorAdminId in ChannelRepository.create).
const CREATOR_ROLE = "member";

const channelNotFound = () => new NotFound({ error: "Channel not found" });

const readScopeOf = (policy: Policy): ChannelReadScope => {
  const member = capabilities(policy, false).includes("channel.read");
  const admin = capabilities(policy, true).includes("channel.read");
  if (member && admin) return "all";
  if (admin) return "admin_only";
  if (member) return "member_only";
  return "none";
};

type Request<Name extends keyof (typeof ChannelsApi)["endpoints"]> = RequestOf<
  typeof ChannelsApi,
  Name
>;

const makeList = Effect.gen(function* () {
  const channels = yield* ChannelRepository;
  const identities = yield* IdentityRepository;

  return Effect.fn("ChannelsHandlers.list")(function* ({
    query,
  }: Request<"list">) {
    const after = yield* readTimeCursor(query.cursor, isUuid);
    const { userId, applicationId } = yield* CurrentUser;
    const app = yield* identities.application(applicationId);
    if (Option.isNone(app)) {
      return yield* new Unauthorized({ error: "Unknown application" });
    }
    const { policy } = app.value;
    // Evaluate both channel.list and channel.read against the exact same
    // persisted policy version so cached and persisted policies never mix.
    if (!capabilities(policy, false).includes("channel.list")) {
      return yield* new Forbidden({ error: "Action denied by policy" });
    }
    const page = yield* channels.listForUser(
      applicationId,
      userId,
      readScopeOf(policy),
      { status: query.status, type: query.type },
      after,
      query.limit ?? CHANNEL_LIST_PAGE_DEFAULT,
    );
    return {
      channels: page.channels.map(({ is_admin, ...channel }) => ({
        ...channel,
        my_capabilities: capabilities(policy, is_admin, channel.status),
      })),
      next_cursor: nextTimeCursor(page.next),
    };
  });
});

const makeUnreadSummary = Effect.gen(function* () {
  const channels = yield* ChannelRepository;
  const identities = yield* IdentityRepository;

  return Effect.fn("ChannelsHandlers.unreadSummary")(function* ({
    query,
  }: Request<"unreadSummary">) {
    const { userId, applicationId } = yield* CurrentUser;
    const app = yield* identities.application(applicationId);
    if (Option.isNone(app)) {
      return yield* new Unauthorized({ error: "Unknown application" });
    }
    const { policy } = app.value;
    if (!capabilities(policy, false).includes("channel.list")) {
      return yield* new Forbidden({ error: "Action denied by policy" });
    }
    return yield* channels.unreadSummaryForUser(
      applicationId,
      userId,
      readScopeOf(policy),
      { status: query.status, type: query.type },
    );
  });
});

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
    const app = yield* identities.application(applicationId);
    if (Option.isNone(app)) {
      return yield* new Unauthorized({ error: "Unknown application" });
    }
    return {
      ...created,
      my_capabilities: capabilities(app.value.policy, true, created.status),
    };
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
        list: makeList,
        create: makeCreate,
        unreadSummary: makeUnreadSummary,
        get: makeGet,
        update: makeUpdate,
        addParticipant: makeAddParticipant,
        removeParticipant: makeRemoveParticipant,
      }),
      (all) => handlers.handleAll(all),
    ),
);
