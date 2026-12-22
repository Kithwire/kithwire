import type { AdminHttp, RequestOptions } from "../http";
import { walkPages } from "../pagination";
import type {
  IssuedSession,
  IssueSessionOptions,
  ListUsersParams,
  Page,
  PageParams,
  Session,
  User,
  UserProfile,
  UserStatus,
  WalkParams,
} from "../types";
import * as wire from "../wire";

/** The sessions of one User. */
export interface UserSessionsResource {
  /**
   * Issues a session token for the User, to hand to the client SDK. Each call
   * issues a new session, so it is never retried. Grant: `sessions.issue`.
   */
  issue(
    userId: string,
    session?: IssueSessionOptions,
    options?: RequestOptions,
  ): Promise<IssuedSession>;
  /** One page of the User's sessions, newest first. Grant: `users.read`. */
  list(
    userId: string,
    params?: PageParams,
    options?: RequestOptions,
  ): Promise<Page<Session>>;
  /** Every session of the User, newest first. Grant: `users.read`. */
  listAll(
    userId: string,
    params?: WalkParams<PageParams>,
    options?: RequestOptions,
  ): AsyncGenerator<Session>;
  /** Ends every session of the User, as a sign-out everywhere. Grant: `sessions.revoke`. */
  revokeAll(userId: string, options?: RequestOptions): Promise<void>;
}

export interface UsersResource {
  /**
   * Creates the User, or updates the profile of an existing one; absent fields
   * keep their stored value. Safe to call on every sign-in. Grant: `users.write`,
   * and `users.rate_limits` too when `rateLimitMultiplier` is set.
   */
  upsert(
    userId: string,
    profile?: UserProfile,
    options?: RequestOptions,
  ): Promise<User>;
  /** Grant: `users.read`. */
  get(userId: string, options?: RequestOptions): Promise<User>;
  /** One page, ordered by id. Grant: `users.read`. */
  list(params?: ListUsersParams, options?: RequestOptions): Promise<Page<User>>;
  /** Every matching User, page by page. Grant: `users.read`. */
  listAll(
    params?: WalkParams<ListUsersParams>,
    options?: RequestOptions,
  ): AsyncGenerator<User>;
  /** `disabled` ends the User's sessions and refuses new ones. Grant: `users.write`. */
  setStatus(
    userId: string,
    status: UserStatus,
    options?: RequestOptions,
  ): Promise<User>;
  readonly sessions: UserSessionsResource;
}

/** Sessions by their own id; a User's sessions are under `users.sessions`. */
export interface SessionsResource {
  /** Ends one session; its sockets close. Grant: `sessions.revoke`. */
  revoke(sessionId: string, options?: RequestOptions): Promise<void>;
}

const createUserSessionsResource = (http: AdminHttp): UserSessionsResource => {
  const list: UserSessionsResource["list"] = (userId, params = {}, options) =>
    http.call(
      "directory.listSessions",
      () => ({ params: { userId }, query: wire.encode.page(params) }),
      wire.sessionPage,
      options,
    );
  return {
    issue: (userId, session = {}, options) =>
      http.call(
        "admin.issueSession",
        () => ({
          params: { userId },
          body: wire.encode.sessionOptions(session, http.now()),
        }),
        wire.issuedSession,
        options,
      ),
    list,
    listAll: (userId, params = {}, options) =>
      walkPages((cursor) => list(userId, { ...params, cursor }, options)),
    revokeAll: (userId, options) =>
      http.call(
        "admin.revokeUserSessions",
        () => ({ params: { userId }, body: {} }),
        wire.acknowledged,
        options,
      ),
  };
};

export const createUsersResource = (http: AdminHttp): UsersResource => {
  const list: UsersResource["list"] = (params = {}, options) =>
    http.call(
      "directory.listUsers",
      () => ({ params: {}, query: wire.encode.usersQuery(params) }),
      wire.userPage,
      options,
    );
  return {
    upsert: (userId, profile = {}, options) =>
      http.call(
        "admin.upsertUser",
        () => ({ params: { userId }, body: wire.encode.userProfile(profile) }),
        wire.user,
        options,
      ),
    get: (userId, options) =>
      http.call(
        "directory.getUser",
        () => ({ params: { userId } }),
        wire.user,
        options,
      ),
    list,
    listAll: (params = {}, options) =>
      walkPages((cursor) => list({ ...params, cursor }, options)),
    setStatus: (userId, status, options) =>
      http.call(
        "admin.userStatus",
        () => ({ params: { userId }, body: { status } }),
        wire.user,
        options,
      ),
    sessions: createUserSessionsResource(http),
  };
};

export const createSessionsResource = (http: AdminHttp): SessionsResource => ({
  revoke: (sessionId, options) =>
    http.call(
      "admin.revokeSession",
      () => ({ params: { sessionId } }),
      wire.none,
      options,
    ),
});
