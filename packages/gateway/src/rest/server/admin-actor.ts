import { Context, Duration, Effect, Layer, Option, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import type { AdminActor, OperatorActor } from "../../auth/admin-access";
import { isKeyGrantableAction } from "../../auth/admin-actions";
import { apiKeyHash, isApiKeyFormat } from "../../auth/api-key-secret";
import { OperatorAuth } from "../../auth/operators/operator-auth";
import { GatewayConfig } from "../../config";
import { ApiKeyRepository } from "../../db/api-keys";
import { type OperatorRow, OperatorRepository } from "../../db/operators";
import { BadRequest, Forbidden, Unauthorized } from "../api/rest-errors";
import { logRejected } from "./admin-audit";
import type { AdminCall } from "./admin-request";
import { makeBoundedWarning } from "../../observability/bounded-warning";
import {
  type ConsoleOriginSettings,
  isSameOrTrustedOrigin,
  originSignals,
} from "./console-origin";

// Unknown, malformed, revoked and expired keys get the same answer.
export const INVALID_API_KEY = "Invalid API key";
// Missing, expired or revoked Console sessions, and disabled Operators.
export const INVALID_CONSOLE_SESSION = "Invalid Console session";
export const MISSING_CREDENTIALS = "Authentication required";

const operatorActor = (operator: OperatorRow): OperatorActor => ({
  _tag: "Operator",
  operatorId: operator.id,
  isOwner: operator.is_owner,
  roles: new Map(
    operator.roles.map((grant) => [
      grant.application_id,
      { role: grant.role, contentRead: grant.content_read },
    ]),
  ),
});

// A refusal before the caller proved who it is: logged, never audited.
const reject = (
  call: AdminCall,
  reason: string,
  error: BadRequest | Unauthorized | Forbidden,
) => Effect.andThen(logRejected(call, reason), Effect.fail(error));

// Failed API-key authentications are logged at most this often per gateway,
// each warning with how many it stands for: a key is 256 random bits, so a
// stream of them is noise, not a lead.
export const KEY_FAILURE_LOG_INTERVAL = Duration.seconds(30);

// The unrevoked API key a bearer secret names, unexpired by the database's
// clock.
const makeApiKeyActor = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  const warnFailure = yield* makeBoundedWarning(KEY_FAILURE_LOG_INTERVAL);
  const find = Effect.fnUntraced(function* (secret: string) {
    if (!isApiKeyFormat(secret)) return undefined;
    const found = yield* keys.findUsableByHash(apiKeyHash(secret));
    if (Option.isNone(found)) return undefined;
    const key = found.value;
    const actor: AdminActor = {
      _tag: "ApiKey",
      keyId: key.id,
      applicationId: key.application_id,
      grants: key.grants.filter(isKeyGrantableAction),
    };
    return actor;
  });
  return Effect.fn("AdminAuthorization.apiKeyActor")(function* (
    call: AdminCall,
    secret: string,
  ) {
    const actor = yield* find(secret);
    if (actor !== undefined) return actor;
    yield* warnFailure((failures) =>
      logRejected(call, "invalid_credential").pipe(
        Effect.annotateLogs({ failures }),
      ),
    );
    return yield* new Unauthorized({ error: INVALID_API_KEY });
  });
});

// The enabled Operator of a valid Console session: the origin check
// (console-origin.ts), then Better Auth proves the session, then one
// read-pool query loads the owner flag and roles.
const makeSessionActor = Effect.gen(function* () {
  const auth = yield* OperatorAuth;
  const operators = yield* OperatorRepository;
  const { console: settings } = yield* GatewayConfig;
  const origins: ConsoleOriginSettings = settings.enabled
    ? settings
    : { publicUrl: undefined, trustedOrigins: [], trustedProxies: [] };
  const find = Effect.fnUntraced(function* (cookie: string) {
    const id = yield* auth.operatorOf(new Headers({ cookie }));
    if (Option.isNone(id)) return undefined;
    const operator = yield* operators.find(id.value);
    if (Option.isNone(operator) || operator.value.disabled_at !== null)
      return undefined;
    return operatorActor(operator.value);
  });
  return Effect.fn("AdminAuthorization.sessionActor")(function* (
    call: AdminCall,
    request: HttpServerRequest.HttpServerRequest,
    cookie: string,
  ) {
    if (!isSameOrTrustedOrigin(origins, originSignals(request)))
      return yield* reject(
        call,
        "cross_origin",
        new Forbidden({ error: "Cross-origin request refused" }),
      );
    const actor = yield* find(cookie);
    if (actor !== undefined) return actor;
    return yield* reject(
      call,
      "invalid_session",
      new Unauthorized({ error: INVALID_CONSOLE_SESSION }),
    );
  });
});

// The one actor a request's credential proves: an API key's bearer secret or
// a Console session cookie, never both. A cookie-authenticated request must
// also pass the origin check (CSRF), whatever its method; API keys are not
// ambient credentials and skip it.
const makeResolveActor = Effect.gen(function* () {
  const auth = yield* OperatorAuth;
  const apiKeyActor = yield* makeApiKeyActor;
  const sessionActor = yield* makeSessionActor;

  return Effect.fn("AdminAuthorization.resolveActor")(function* (
    call: AdminCall,
    credential: Redacted.Redacted<string>,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const secret = Redacted.value(credential);
    const cookie = request.headers["cookie"];
    const hasSession = cookie !== undefined && auth.carriesSession(cookie);
    if (secret !== "" && hasSession)
      return yield* reject(
        call,
        "both_credentials",
        new BadRequest({
          error: "Send an API key or a Console session, not both",
        }),
      );
    if (secret !== "") return yield* apiKeyActor(call, secret);
    if (hasSession) return yield* sessionActor(call, request, cookie);
    return yield* reject(
      call,
      "missing_credential",
      new Unauthorized({ error: MISSING_CREDENTIALS }),
    );
  });
});

// The resolver both Admin API middlewares share, so the gateway has one
// failed-key warning budget.
export class AdminActorResolver extends Context.Service<
  AdminActorResolver,
  { readonly resolve: Effect.Success<typeof makeResolveActor> }
>()("@kithwire/gateway/rest/AdminActorResolver") {
  static readonly layer = Layer.effect(
    AdminActorResolver,
    Effect.map(makeResolveActor, (resolve) => ({ resolve })),
  );
}
