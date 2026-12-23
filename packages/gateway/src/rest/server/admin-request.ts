import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import type { HttpApiEndpoint } from "effect/http-api";
import type { AdminAction } from "../../auth/admin-actions";
import { isApplicationId, isUserId } from "../../auth/identifiers";
import type { AdminApi } from "../api/admin-api";
import type { AdminApiKeysApi } from "../api/admin-api-keys-api";
import type { AdminApplicationApi } from "../api/admin-application-api";
import type { AdminContentApi } from "../api/admin-content-api";
import type { AdminDirectoryApi } from "../api/admin-directory-api";
import type { AdminDeploymentApi } from "../api/admin-deployment-api";
import type { AdminPushApi } from "../api/admin-push-api";
import type { AdminWebhooksApi } from "../api/admin-webhooks-api";

export const MAX_ADMIN_PATH_LENGTH = 2048;
const MAX_USER_ID_CODE_POINTS = 128;
const ENCODED_USER_SEGMENT = /^[A-Za-z0-9._~!$&'()*+,;=:@%+-]+$/;

// What a deployment endpoint any Operator may call records as its action.
export const ANY_OPERATOR = "console.read";
export type CallAction = AdminAction | typeof ANY_OPERATOR;

type EndpointActions<
  Group extends { readonly endpoints: object },
  Action = AdminAction,
> = Record<keyof Group["endpoints"], Action>;

// The catalog action every Admin API endpoint needs; a group or endpoint
// missing here does not compile.
const ADMIN_ENDPOINT_ACTIONS = {
  admin: {
    upsertUser: "users.write",
    userStatus: "users.write",
    issueSession: "sessions.issue",
    revokeUserSessions: "sessions.revoke",
    revokeSession: "sessions.revoke",
    createChannel: "channels.write",
    updateChannel: "channels.write",
    addMember: "members.write",
    removeMember: "members.write",
    assignAdmin: "admins.assign",
    removeAdmin: "admins.assign",
    getPolicy: "application.read",
    putPolicy: "policy.write",
  },
  application: {
    get: "application.read",
    update: "application.write",
  },
  directory: {
    listUsers: "users.read",
    getUser: "users.read",
    listSessions: "users.read",
    listChannels: "channels.read",
    getChannel: "channels.read",
    listParticipants: "channels.read",
  },
  // messages.read is a Content read, recorded by its handlers.
  content: {
    listMessages: "messages.read",
    deleteMessage: "messages.delete",
    attachmentUrl: "messages.read",
    listAuditEvents: "audit.read",
  },
  apiKeys: {
    list: "api_keys.manage",
    create: "api_keys.manage",
    update: "api_keys.manage",
    roll: "api_keys.manage",
    revoke: "api_keys.manage",
  },
  // Leaving an endpoint with include_content also needs messages.read,
  // decided by its handlers (rest/server/admin-webhook-handlers.ts).
  webhooks: {
    list: "webhooks.manage",
    create: "webhooks.manage",
    get: "webhooks.manage",
    update: "webhooks.manage",
    rollSecret: "webhooks.manage",
    remove: "webhooks.manage",
    listDeliveries: "webhooks.manage",
    redeliver: "webhooks.manage",
  },
  // Leaving push with include_content also needs messages.read, decided by
  // its handlers (rest/server/admin-push-handlers.ts).
  push: {
    get: "push.manage",
    save: "push.manage",
    remove: "push.manage",
    test: "push.manage",
  },
  // Deployment level: Operators only (rest/api/admin-deployment-api.ts).
  deployment: {
    me: ANY_OPERATOR,
    listApplications: ANY_OPERATOR,
    createApplication: "applications.create",
    listOperators: "operators.manage",
    createOperator: "operators.manage",
    updateOperator: "operators.manage",
    resetLink: "operators.manage",
    listAuditEvents: "operators.manage",
  },
} as const satisfies {
  admin: EndpointActions<typeof AdminApi>;
  application: EndpointActions<typeof AdminApplicationApi>;
  directory: EndpointActions<typeof AdminDirectoryApi>;
  content: EndpointActions<typeof AdminContentApi>;
  apiKeys: EndpointActions<typeof AdminApiKeysApi>;
  webhooks: EndpointActions<typeof AdminWebhooksApi>;
  push: EndpointActions<typeof AdminPushApi>;
  deployment: EndpointActions<typeof AdminDeploymentApi, CallAction>;
};

const ACTION_LOOKUP: Readonly<
  Record<string, Readonly<Record<string, CallAction>>>
> = ADMIN_ENDPOINT_ACTIONS;

// What Admin API authorization and audit read from a request.
export interface AdminCall {
  readonly method: string;
  // The raw path before any query.
  readonly path: string;
  // The path's Application segment, as sent; undefined at deployment level.
  readonly app: string | undefined;
  readonly requestId: string | undefined;
  readonly action: CallAction;
  // False when an identifier in the path breaks its contract.
  readonly validPath: boolean;
  // A grandfathered user id named by the path, which must already exist.
  readonly legacyUser: string | undefined;
}

// A user segment decoded exactly once, or undefined when it is none.
const decodeUserSegment = (segment: string): string | undefined => {
  if (!ENCODED_USER_SEGMENT.test(segment)) return undefined;
  let user: string;
  try {
    user = decodeURIComponent(segment);
  } catch {
    return undefined; // Malformed percent-encoding: not a user reference.
  }
  return user !== "" &&
    [...user].length <= MAX_USER_ID_CODE_POINTS &&
    !user.includes("\0")
    ? user
    : undefined;
};

// static and application segments keep their strict unencoded
// contract; only the endpoint's :userId segment may be encoded.
const checkPath = (template: string, path: string) => {
  const segments = path.split("/").slice(1);
  const names = template.split("/").slice(1);
  const userIndex = names.indexOf(":userId");
  let legacyUser: string | undefined;
  for (const [index, segment] of segments.entries()) {
    if (isUserId(segment)) continue;
    const user = index === userIndex ? decodeUserSegment(segment) : undefined;
    if (user === undefined) return { valid: false, legacyUser: undefined };
    if (!isUserId(user)) legacyUser = user;
  }
  const appIndex = names.indexOf(":app");
  return {
    valid:
      path.length <= MAX_ADMIN_PATH_LENGTH &&
      (appIndex === -1 || isApplicationId(segments[appIndex] ?? "")),
    legacyUser,
  };
};

export const readAdminCall = Effect.fn("AdminAuthorization.readCall")(
  function* (group: string, endpoint: HttpApiEndpoint.Top) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const path = request.originalUrl.split("?")[0]!;
    const action = ACTION_LOOKUP[group]?.[endpoint.identifier];
    if (action === undefined)
      return yield* Effect.die(
        new Error(`No action for ${group}.${endpoint.identifier}`),
      );
    const { valid, legacyUser } = checkPath(endpoint.path, path);
    const appIndex = endpoint.path.split("/").indexOf(":app");
    return {
      method: request.method,
      path,
      app: appIndex === -1 ? undefined : (path.split("/")[appIndex] ?? ""),
      // Set and bounded by withRequestContext (observability/request-context.ts).
      requestId: request.headers["x-request-id"],
      action,
      validPath: valid,
      legacyUser,
    } satisfies AdminCall;
  },
);
