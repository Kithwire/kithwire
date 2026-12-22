import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { RestApi } from "../api/api";
import { CurrentUser } from "../api/authorization";
export const SessionHandlers = HttpApiBuilder.group(
  RestApi,
  "session",
  (handlers) =>
    handlers.handle(
      "get",
      Effect.fn("SessionHandlers.get")(function* () {
        const p = yield* CurrentUser;
        return {
          application_id: p.applicationId,
          user_id: p.userId,
          session_id: p.sessionId,
          expires_at: p.expiresAt,
        };
      }),
    ),
);
