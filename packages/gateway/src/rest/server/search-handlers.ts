import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { DEFAULT_PAGE_SIZE, MessageRepository } from "../../db/messages";
import { RateLimiters } from "../../rate-limit/rate-limiters";
import { searchResponse } from "./message-read-responses";
import { RestApi } from "../api/api";
import { CurrentUser } from "../api/authorization";
import { ServiceUnavailable, TooManyRequests } from "../api/rest-errors";

export const SearchHandlers = HttpApiBuilder.group(
  RestApi,
  "search",
  Effect.fn("SearchHandlers")(function* (handlers) {
    const messages = yield* MessageRepository;
    const limits = yield* RateLimiters;

    return handlers.handle(
      "messages",
      Effect.fnUntraced(function* ({ params, query }) {
        const { userId, applicationId } = yield* CurrentUser;
        if (!(yield* limits.search({ applicationId, userId })))
          return yield* new TooManyRequests({ error: "Rate limit exceeded" });
        const found = yield* messages
          .search(params.channelId, query.q, query.limit ?? DEFAULT_PAGE_SIZE)
          .pipe(
            Effect.catchTag("SearchTimedOut", () =>
              Effect.fail(
                new ServiceUnavailable({ error: "Search timed out" }),
              ),
            ),
          );
        return yield* searchResponse(found);
      }),
    );
  }),
);
