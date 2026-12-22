import { AuthorizationSnapshots } from "../../auth/authorization-snapshots";
import { Effect, Option } from "effect";
import { AdminChannelRepository } from "../../db/admin-channels";
import { ChannelRepository } from "../../db/channels";
import { IdentityRepository } from "../../db/identities";
import { ParticipantRepository } from "../../db/participants";
import type { RequestOf } from "../api/request-of";
import { NotFound } from "../api/rest-errors";
import type { AdminApi } from "../api/admin-api";
import { CurrentAdmin } from "../api/admin-authorization";
import { recordAudit } from "./admin-audit";
import { makeChannelMembers } from "./channel-members";

type Request<Name extends keyof (typeof AdminApi)["endpoints"]> = RequestOf<
  typeof AdminApi,
  Name
>;

const channelNotFound = () => new NotFound({ error: "Channel not found" });

// The path's channel, when it belongs to the path's application.
const makeRequireChannel = Effect.gen(function* () {
  const channels = yield* ChannelRepository;
  return Effect.fn("AdminHandlers.requireChannel")(function* (
    app: string,
    channelId: string,
  ) {
    const channel = yield* channels.get(channelId);
    if (Option.isNone(channel) || channel.value.application_id !== app)
      return yield* channelNotFound();
    return channel.value;
  });
});

const makeCreateChannel = Effect.gen(function* () {
  const channels = yield* ChannelRepository;
  const members = yield* makeChannelMembers;
  return Effect.fn("AdminHandlers.createChannel")(function* ({
    params,
    payload,
  }: Request<"createChannel">) {
    const channel = yield* channels.create(
      payload.type,
      payload.metadata ?? {},
      yield* members.requireMembers(params.app, payload.participants),
      params.app,
    );
    yield* recordAudit({ created: { channel_id: channel.id } });
    return channel;
  });
});

const makeUpdateChannel = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const channels = yield* ChannelRepository;
  const adminChannels = yield* AdminChannelRepository;
  return Effect.fn("AdminHandlers.updateChannel")(function* ({
    params,
    payload,
  }: Request<"updateChannel">) {
    // The Application's Channel, and its activity, which updates never change.
    const current = yield* adminChannels.find(params.app, params.channelId);
    if (Option.isNone(current)) return yield* channelNotFound();
    const updated = yield* channels.update(params.channelId, payload);
    if (Option.isNone(updated)) return yield* channelNotFound();
    snapshots.invalidate(params.app, params.channelId);
    return {
      ...updated.value,
      last_message_at: current.value.last_message_at,
    };
  });
});

const makeAddMember = Effect.gen(function* () {
  const members = yield* makeChannelMembers;
  const requireChannel = yield* makeRequireChannel;
  return Effect.fn("AdminHandlers.addMember")(function* ({
    params,
    payload,
  }: Request<"addMember">) {
    yield* requireChannel(params.app, params.channelId);
    yield* members.add(params.app, params.channelId, payload);
    return { ok: true as const };
  });
});

const makeRemoveMember = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const participants = yield* ParticipantRepository;
  const requireChannel = yield* makeRequireChannel;
  return Effect.fn("AdminHandlers.removeMember")(function* ({
    params,
  }: Request<"removeMember">) {
    yield* requireChannel(params.app, params.channelId);
    yield* participants.remove(params.channelId, params.userId);
    snapshots.invalidate(params.app, params.channelId);
  });
});

const makeAdminHandlers = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const participants = yield* ParticipantRepository;
  const requireChannel = yield* makeRequireChannel;
  const setAdmin = Effect.fn("AdminHandlers.setAdmin")(function* (
    { params }: Request<"assignAdmin" | "removeAdmin">,
    isAdmin: boolean,
  ) {
    yield* requireChannel(params.app, params.channelId);
    const changed = yield* participants.setAdmin(
      params.app,
      params.channelId,
      params.userId,
      isAdmin,
    );
    if (!changed)
      return yield* new NotFound({ error: "Active participant not found" });
    snapshots.invalidate(params.app, params.channelId);
  });
  return {
    assignAdmin: (request: Request<"assignAdmin">) =>
      Effect.as(setAdmin(request, true), { ok: true as const }),
    removeAdmin: (request: Request<"removeAdmin">) => setAdmin(request, false),
  };
});

const makePolicyHandlers = Effect.gen(function* () {
  const snapshots = yield* AuthorizationSnapshots;
  const identities = yield* IdentityRepository;
  return {
    getPolicy: Effect.fn("AdminHandlers.getPolicy")(function* () {
      return (yield* CurrentAdmin).application.policy;
    }),
    putPolicy: Effect.fn("AdminHandlers.putPolicy")(function* ({
      params,
      payload,
    }: Request<"putPolicy">) {
      const updated = yield* identities.policy(params.app, payload);
      if (Option.isNone(updated))
        return yield* new NotFound({ error: "Application not found" });
      snapshots.invalidate(params.app);
      return updated.value.policy;
    }),
  };
});

// Channels, their members and admins, and the application's policy, as the
// Admin API manages them.
export const adminChannelHandlers = Effect.map(
  Effect.all({
    createChannel: makeCreateChannel,
    updateChannel: makeUpdateChannel,
    addMember: makeAddMember,
    removeMember: makeRemoveMember,
    admins: makeAdminHandlers,
    policy: makePolicyHandlers,
  }),
  ({ admins, policy, ...handlers }) => ({ ...handlers, ...admins, ...policy }),
);
