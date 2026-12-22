import type { AdminHttp, RequestOptions } from "../http";
import { walkPages } from "../pagination";
import type {
  Channel,
  ChannelChanges,
  ChannelWithParticipants,
  ListChannelsParams,
  NewChannel,
  NewParticipant,
  Page,
  PageParams,
  Participant,
  WalkParams,
} from "../types";
import * as wire from "../wire";
import { createMessagesResource, type MessagesResource } from "./content";

/** The Participants of one Channel. */
export interface ParticipantsResource {
  /**
   * Adds a User to the Channel, or updates a current Participant's role and
   * metadata. A full Channel refuses with KithwireChannelFullError. Grant: `members.write`.
   */
  add(
    channelId: string,
    participant: NewParticipant,
    options?: RequestOptions,
  ): Promise<void>;
  /** One page of the Channel's current Participants. Grant: `channels.read`. */
  list(
    channelId: string,
    params?: PageParams,
    options?: RequestOptions,
  ): Promise<Page<Participant>>;
  /** Every current Participant of the Channel. Grant: `channels.read`. */
  listAll(
    channelId: string,
    params?: WalkParams<PageParams>,
    options?: RequestOptions,
  ): AsyncGenerator<Participant>;
  /** Grant: `members.write`. */
  remove(
    channelId: string,
    userId: string,
    options?: RequestOptions,
  ): Promise<void>;
}

/** The admins of one Channel: Participants to whom the policy's admin rules apply. */
export interface ChannelAdminsResource {
  /** Makes a current Participant a Channel admin. Grant: `admins.assign`. */
  assign(
    channelId: string,
    userId: string,
    options?: RequestOptions,
  ): Promise<void>;
  /** Grant: `admins.assign`. */
  remove(
    channelId: string,
    userId: string,
    options?: RequestOptions,
  ): Promise<void>;
}

export interface ChannelsResource {
  /**
   * Creates a Channel with its first Participants; store the returned `id`.
   * Each call creates a new Channel, so it is never retried. Grant: `channels.write`.
   */
  create(
    channel: NewChannel,
    options?: RequestOptions,
  ): Promise<ChannelWithParticipants>;
  /** Grant: `channels.read`. */
  get(channelId: string, options?: RequestOptions): Promise<Channel>;
  /** One page, most recently active first unless `sort` says otherwise. Grant: `channels.read`. */
  list(
    params?: ListChannelsParams,
    options?: RequestOptions,
  ): Promise<Page<Channel>>;
  /** Every matching Channel, page by page. Grant: `channels.read`. */
  listAll(
    params?: WalkParams<ListChannelsParams>,
    options?: RequestOptions,
  ): AsyncGenerator<Channel>;
  /** Changes the status or replaces the metadata. Grant: `channels.write`. */
  update(
    channelId: string,
    changes: ChannelChanges,
    options?: RequestOptions,
  ): Promise<ChannelWithParticipants>;
  readonly participants: ParticipantsResource;
  readonly admins: ChannelAdminsResource;
  readonly messages: MessagesResource;
}

const createParticipantsResource = (http: AdminHttp): ParticipantsResource => {
  const list: ParticipantsResource["list"] = (
    channelId,
    params = {},
    options,
  ) =>
    http.call(
      "directory.listParticipants",
      () => ({ params: { channelId }, query: wire.encode.page(params) }),
      wire.participantPage,
      options,
    );
  return {
    add: (channelId, participant, options) =>
      http.call(
        "admin.addMember",
        () => ({
          params: { channelId },
          body: wire.encode.newParticipant(participant),
        }),
        wire.acknowledged,
        options,
      ),
    list,
    listAll: (channelId, params = {}, options) =>
      walkPages((cursor) => list(channelId, { ...params, cursor }, options)),
    remove: (channelId, userId, options) =>
      http.call(
        "admin.removeMember",
        () => ({ params: { channelId, userId } }),
        wire.none,
        options,
      ),
  };
};

const createChannelAdminsResource = (
  http: AdminHttp,
): ChannelAdminsResource => ({
  assign: (channelId, userId, options) =>
    http.call(
      "admin.assignAdmin",
      () => ({ params: { channelId, userId } }),
      wire.acknowledged,
      options,
    ),
  remove: (channelId, userId, options) =>
    http.call(
      "admin.removeAdmin",
      () => ({ params: { channelId, userId } }),
      wire.none,
      options,
    ),
});

export const createChannelsResource = (http: AdminHttp): ChannelsResource => {
  const list: ChannelsResource["list"] = (params = {}, options) =>
    http.call(
      "directory.listChannels",
      () => ({ params: {}, query: wire.encode.channelsQuery(params) }),
      wire.channelPage,
      options,
    );
  return {
    create: (channel, options) =>
      http.call(
        "admin.createChannel",
        () => ({ params: {}, body: wire.encode.newChannel(channel) }),
        wire.createdChannel,
        options,
      ),
    get: (channelId, options) =>
      http.call(
        "directory.getChannel",
        () => ({ params: { channelId } }),
        wire.channel,
        options,
      ),
    list,
    listAll: (params = {}, options) =>
      walkPages((cursor) => list({ ...params, cursor }, options)),
    update: (channelId, changes, options) =>
      http.call(
        "admin.updateChannel",
        () => ({
          params: { channelId },
          body: wire.encode.channelChanges(changes),
        }),
        wire.updatedChannel,
        options,
      ),
    participants: createParticipantsResource(http),
    admins: createChannelAdminsResource(http),
    messages: createMessagesResource(http),
  };
};
