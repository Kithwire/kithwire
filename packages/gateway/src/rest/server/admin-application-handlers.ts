import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { ApplicationRepository } from "../../db/applications";
import type { ApplicationRow } from "../../db/identities";
import { RestApi } from "../api/api";
import type { AdminApplicationApi } from "../api/admin-application-api";
import { CurrentAdmin } from "../api/admin-authorization";
import type { RequestOf } from "../api/request-of";
import { BadRequest, NotFound } from "../api/rest-errors";

type Request<Name extends keyof (typeof AdminApplicationApi)["endpoints"]> =
  RequestOf<typeof AdminApplicationApi, Name>;

const invalidLifetimes = () =>
  new BadRequest({
    error:
      "session_max_ttl_seconds must be at least session_ttl_seconds, and both at most 2592000",
  });

// The settings the Admin API shows: never the policy, which has its own
// endpoints.
export const applicationBody = (application: ApplicationRow) => ({
  id: application.id,
  name: application.name,
  session_ttl_seconds: application.session_ttl_seconds,
  session_max_ttl_seconds: application.session_max_ttl_seconds,
  created_at: application.created_at,
  updated_at: application.updated_at,
});

const makeUpdate = Effect.gen(function* () {
  const applications = yield* ApplicationRepository;
  return Effect.fn("ApplicationHandlers.update")(function* ({
    params,
    payload,
  }: Request<"update">) {
    const { application } = yield* CurrentAdmin;
    // The lifetimes the change leaves, checked as sql/006 does; the
    // database still refuses a concurrent change that breaks them.
    const ttl = payload.session_ttl_seconds ?? application.session_ttl_seconds;
    const max =
      payload.session_max_ttl_seconds ?? application.session_max_ttl_seconds;
    if (max < ttl) return yield* invalidLifetimes();
    const updated = yield* applications
      .update(params.app, payload)
      .pipe(
        Effect.catchTag("InvalidSessionLifetimes", () =>
          Effect.fail(invalidLifetimes()),
        ),
      );
    if (Option.isNone(updated))
      return yield* new NotFound({ error: "Application not found" });
    return updated.value;
  });
});

// An Application's own settings. Snapshots need no invalidation: they hold
// the policy only, which these endpoints never change.
export const ApplicationHandlers = HttpApiBuilder.group(
  RestApi,
  "application",
  (handlers) =>
    Effect.map(makeUpdate, (update) =>
      handlers.handleAll({
        get: Effect.fn("ApplicationHandlers.get")(function* () {
          return applicationBody((yield* CurrentAdmin).application);
        }),
        update,
      }),
    ),
);
