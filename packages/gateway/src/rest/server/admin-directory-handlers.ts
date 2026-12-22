import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { isUuid } from "../../auth/identifiers";
import { AdminChannelRepository } from "../../db/admin-channels";
import { AdminUserRepository } from "../../db/admin-users";
import { IdentityRepository } from "../../db/identities";
import { RestApi } from "../api/api";
import type { AdminDirectoryApi } from "../api/admin-directory-api";
import { ADMIN_PAGE_DEFAULT } from "../api/admin-pages";
import type { RequestOf } from "../api/request-of";
import { BadRequest, NotFound } from "../api/rest-errors";
import {
  nextKeyCursor,
  nextPhaseCursor,
  nextTimeCursor,
  readKeyCursor,
  readPhaseCursor,
  readTimeCursor,
} from "./admin-cursors";

type Request<Name extends keyof (typeof AdminDirectoryApi)["endpoints"]> =
  RequestOf<typeof AdminDirectoryApi, Name>;

const MAX_USER_ID_CODE_POINTS = 128;
// Any stored user id, grandfathered ones included: a cursor only bounds a
// comparison.
const isStoredUserId = (id: string) =>
  [...id].length <= MAX_USER_ID_CODE_POINTS && !id.includes("\0");

const CHANNEL_PHASES = ["active", "created"] as const;

export const channelNotFound = () =>
  new NotFound({ error: "Channel not found" });

const makeUsers = Effect.gen(function* () {
  const users = yield* AdminUserRepository;
  const identities = yield* IdentityRepository;
  const requireUser = Effect.fn("DirectoryHandlers.requireUser")(function* (
    app: string,
    userId: string,
  ) {
    const user = yield* identities.user(app, userId);
    if (Option.isNone(user))
      return yield* new NotFound({ error: "User not found" });
    return user.value;
  });
  return {
    listUsers: Effect.fn("DirectoryHandlers.listUsers")(function* ({
      params,
      query,
    }: Request<"listUsers">) {
      const after = yield* readKeyCursor(query.cursor, isStoredUserId);
      const page = yield* users.list(
        params.app,
        { q: query.q, status: query.status },
        after,
        query.limit ?? ADMIN_PAGE_DEFAULT,
      );
      return { items: page.users, next_cursor: nextKeyCursor(page.next) };
    }),
    getUser: ({ params }: Request<"getUser">) =>
      requireUser(params.app, params.userId),
    listSessions: Effect.fn("DirectoryHandlers.listSessions")(function* ({
      params,
      query,
    }: Request<"listSessions">) {
      const after = yield* readTimeCursor(query.cursor, isUuid);
      // A User of another Application, or none: 404, as getUser answers.
      yield* requireUser(params.app, params.userId);
      const page = yield* users.sessions(
        params.app,
        params.userId,
        after,
        query.limit ?? ADMIN_PAGE_DEFAULT,
      );
      return { items: page.sessions, next_cursor: nextTimeCursor(page.next) };
    }),
  };
});

const makeChannels = Effect.gen(function* () {
  const channels = yield* AdminChannelRepository;
  const requireChannel = Effect.fn("DirectoryHandlers.requireChannel")(
    function* (app: string, channelId: string) {
      const channel = yield* channels.find(app, channelId);
      if (Option.isNone(channel)) return yield* channelNotFound();
      return channel.value;
    },
  );
  return {
    listChannels: Effect.fn("DirectoryHandlers.listChannels")(function* ({
      params,
      query,
    }: Request<"listChannels">) {
      const sort = query.sort ?? "last_activity";
      const after = yield* readPhaseCursor(
        query.cursor,
        CHANNEL_PHASES,
        isUuid,
      );
      // Only the activity order has an active phase.
      if (sort === "created" && after?.phase === "active")
        return yield* new BadRequest({ error: "Invalid cursor" });
      const page = yield* channels.list(
        params.app,
        { type: query.type, status: query.status },
        sort,
        after,
        query.limit ?? ADMIN_PAGE_DEFAULT,
      );
      return { items: page.channels, next_cursor: nextPhaseCursor(page.next) };
    }),
    getChannel: ({ params }: Request<"getChannel">) =>
      requireChannel(params.app, params.channelId),
    listParticipants: Effect.fn("DirectoryHandlers.listParticipants")(
      function* ({ params, query }: Request<"listParticipants">) {
        const after = yield* readKeyCursor(query.cursor, isStoredUserId);
        yield* requireChannel(params.app, params.channelId);
        const page = yield* channels.participants(
          params.channelId,
          after,
          query.limit ?? ADMIN_PAGE_DEFAULT,
        );
        return {
          items: page.participants,
          next_cursor: nextKeyCursor(page.next),
        };
      },
    ),
  };
});

// Users, Sessions, Channels and members as the Console lists them.
export const DirectoryHandlers = HttpApiBuilder.group(
  RestApi,
  "directory",
  (handlers) =>
    Effect.map(Effect.all([makeUsers, makeChannels]), ([users, channels]) =>
      handlers.handleAll({ ...users, ...channels }),
    ),
);
