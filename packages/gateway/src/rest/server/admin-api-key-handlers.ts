import { Clock, Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  type AdminActor,
  actorLabel,
  heldActions,
} from "../../auth/admin-access";
import {
  isKeyGrantableAction,
  KEY_GRANTABLE_ACTIONS,
  type KeyGrantableAction,
} from "../../auth/admin-actions";
import { generateApiKeySecret } from "../../auth/api-key-secret";
import { isUuid } from "../../auth/identifiers";
import { type ApiKeyRow, ApiKeyRepository } from "../../db/api-keys";
import { RestApi } from "../api/api";
import type { AdminApiKeysApi } from "../api/admin-api-keys-api";
import { CurrentAdmin } from "../api/admin-authorization";
import { ADMIN_PAGE_DEFAULT } from "../api/admin-pages";
import type { RequestOf } from "../api/request-of";
import { BadRequest, Conflict, Forbidden, NotFound } from "../api/rest-errors";
import { recordAudit } from "./admin-audit";
import { nextTimeCursor, readTimeCursor } from "./admin-cursors";

type Request<Name extends keyof (typeof AdminApiKeysApi)["endpoints"]> =
  RequestOf<typeof AdminApiKeysApi, Name>;

const keyNotFound = () => new NotFound({ error: "API key not found" });
const nameTaken = () =>
  new Conflict({ error: "An API key with this name already exists" });

// Once each, in catalog order.
const normalized = (grants: ReadonlyArray<KeyGrantableAction>) =>
  KEY_GRANTABLE_ACTIONS.filter((action) => grants.includes(action));

const body = (key: ApiKeyRow) => ({
  id: key.id,
  name: key.name,
  prefix: key.prefix,
  // A grant the catalog no longer has is not shown; it allows nothing.
  grants: key.grants.filter(isKeyGrantableAction),
  created_at: key.created_at,
  created_by: key.created_by,
  expires_at: key.expires_at,
  last_used_at: key.last_used_at,
  revoked_at: key.revoked_at,
});

// No actor gives or takes over more than it holds on the Application
// (heldActions): the grants it puts on a key, and the current grants of a key
// it changes, rolls or revokes, are within its own. So a manager without
// content_read cannot mint `messages.read`, only the Deployment owner or a key
// holding `sessions.issue` can create one with it, and a weaker key cannot
// take over or lock out a stronger one.
const held = (actor: AdminActor, app: string) => heldActions(actor, app) ?? [];

// The catalog actions the actor lacks on the Application: the statement
// guard of update, roll and revoke.
const withheldFrom = (actor: AdminActor, app: string) => {
  const holds = held(actor, app);
  return KEY_GRANTABLE_ACTIONS.filter((action) => !holds.includes(action));
};

const beyondCaller = (
  grants: ReadonlyArray<string>,
  holds: ReadonlyArray<string>,
) =>
  grants.some((grant) => isKeyGrantableAction(grant) && !holds.includes(grant));

const requireGrantable = Effect.fn("ApiKeyHandlers.requireGrantable")(
  function* (actor: AdminActor, app: string, grants: ReadonlyArray<string>) {
    if (beyondCaller(grants, held(actor, app)))
      return yield* new Forbidden({
        error: "Cannot grant actions the caller does not hold",
      });
  },
);

const keyBeyondCaller = () =>
  new Forbidden({
    error: "The API key holds actions the caller does not hold",
  });

const makeList = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  return Effect.fn("ApiKeyHandlers.list")(function* ({
    params,
    query,
  }: Request<"list">) {
    const after = yield* readTimeCursor(query.cursor, isUuid);
    const page = yield* keys.list(
      params.app,
      after,
      query.limit ?? ADMIN_PAGE_DEFAULT,
    );
    return {
      items: page.keys.map(body),
      next_cursor: nextTimeCursor(page.next),
    };
  });
});

const makeCreate = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  return Effect.fn("ApiKeyHandlers.create")(function* ({
    params,
    payload,
  }: Request<"create">) {
    const { actor } = yield* CurrentAdmin;
    const grants = normalized(payload.grants);
    yield* requireGrantable(actor, params.app, grants);
    const expiresAt = payload.expires_at ?? null;
    if (
      expiresAt !== null &&
      expiresAt.getTime() <= (yield* Clock.currentTimeMillis)
    )
      return yield* new BadRequest({
        error: "expires_at must be in the future",
      });
    const secret = generateApiKeySecret();
    const key = yield* keys
      .create({
        applicationId: params.app,
        name: payload.name,
        grants,
        hash: secret.hash,
        prefix: secret.prefix,
        createdBy: actorLabel(actor),
        expiresAt,
      })
      .pipe(Effect.catchTag("ApiKeyNameTaken", () => nameTaken()));
    yield* recordAudit({ created: { api_key_id: key.id } });
    return { ...body(key), secret: secret.secret };
  });
});

// The unrevoked key of the Application the actor may change; refuses one
// whose current grants exceed the actor's.
const makeManagedKey = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  return Effect.fn("ApiKeyHandlers.managedKey")(function* (
    actor: AdminActor,
    app: string,
    keyId: string,
  ) {
    const current = yield* keys.find(app, keyId);
    if (Option.isNone(current)) return yield* keyNotFound();
    if (beyondCaller(current.value.grants, held(actor, app)))
      return yield* keyBeyondCaller();
    return current.value;
  });
});

// A guarded statement that changed nothing: the key was revoked meanwhile, or
// its grants grew beyond the actor's.
const makeUnchanged = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  return Effect.fn("ApiKeyHandlers.unchanged")(function* (
    app: string,
    keyId: string,
  ) {
    return Option.isSome(yield* keys.find(app, keyId))
      ? yield* keyBeyondCaller()
      : yield* keyNotFound();
  });
});

const makeUpdate = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  const managedKey = yield* makeManagedKey;
  const unchanged = yield* makeUnchanged;
  return Effect.fn("ApiKeyHandlers.update")(function* ({
    params,
    payload,
  }: Request<"update">) {
    const { actor } = yield* CurrentAdmin;
    yield* managedKey(actor, params.app, params.keyId);
    const grants =
      payload.grants === undefined ? undefined : normalized(payload.grants);
    if (grants !== undefined)
      yield* requireGrantable(actor, params.app, grants);
    const updated = yield* keys
      .update(
        params.app,
        params.keyId,
        { name: payload.name, grants },
        withheldFrom(actor, params.app),
      )
      .pipe(Effect.catchTag("ApiKeyNameTaken", () => nameTaken()));
    if (Option.isNone(updated))
      return yield* unchanged(params.app, params.keyId);
    return body(updated.value);
  });
});

// A new secret in place: same id, name, grants and history; the old secret
// stops working with the commit.
const makeRoll = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  const managedKey = yield* makeManagedKey;
  const unchanged = yield* makeUnchanged;
  return Effect.fn("ApiKeyHandlers.roll")(function* ({
    params,
  }: Request<"roll">) {
    const { actor } = yield* CurrentAdmin;
    yield* managedKey(actor, params.app, params.keyId);
    const secret = generateApiKeySecret();
    const rolled = yield* keys.roll(
      params.app,
      params.keyId,
      secret,
      withheldFrom(actor, params.app),
    );
    if (Option.isNone(rolled))
      return yield* unchanged(params.app, params.keyId);
    return { ...body(rolled.value), secret: secret.secret };
  });
});

const makeRevoke = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  const managedKey = yield* makeManagedKey;
  const unchanged = yield* makeUnchanged;
  return Effect.fn("ApiKeyHandlers.revoke")(function* ({
    params,
  }: Request<"revoke">) {
    const { actor } = yield* CurrentAdmin;
    yield* managedKey(actor, params.app, params.keyId);
    const revoked = yield* keys.revoke(
      params.app,
      params.keyId,
      withheldFrom(actor, params.app),
    );
    if (Option.isNone(revoked))
      return yield* unchanged(params.app, params.keyId);
  });
});

export const ApiKeyHandlers = HttpApiBuilder.group(
  RestApi,
  "apiKeys",
  (handlers) =>
    Effect.map(
      Effect.all({
        list: makeList,
        create: makeCreate,
        update: makeUpdate,
        roll: makeRoll,
        revoke: makeRevoke,
      }),
      (all) => handlers.handleAll(all),
    ),
);
