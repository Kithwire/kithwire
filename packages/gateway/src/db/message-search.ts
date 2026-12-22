import { ReadDatabase } from "./postgres-client";
import { Duration, Effect, Schema } from "effect";
import { Metrics } from "../observability/metrics";
import { messageReadQueries } from "./message-queries";
import {
  repositoryCall,
  type UnexpectedDatabaseFailure,
} from "./repository-call";

// How long a search statement may run. Through its index (sql/009) a search
// takes milliseconds; one that does not (a term in most of a long channel, a
// cold cache, a lock) gives up rather than hold a pooled connection that
// sends and deliveries need. Set inside the search's own transaction, so no
// other statement on the connection is bounded by it.
export const SEARCH_STATEMENT_TIMEOUT = Duration.seconds(2);

export class SearchTimedOut extends Schema.TaggedError<SearchTimedOut>()(
  "SearchTimedOut",
  {},
) {}

const giveUpOnTimeout = <A, R>(
  self: Effect.Effect<A, UnexpectedDatabaseFailure, R>,
) =>
  Effect.catchReason(self, "SqlError", "StatementTimeoutError", () =>
    Effect.fail(new SearchTimedOut({})),
  );

// MessageRepository.search: one transaction, so the timeout bounds only it.
export const makeMessageSearch = Effect.gen(function* () {
  const sql = yield* ReadDatabase;
  const call = repositoryCall(yield* Metrics);
  const queries = messageReadQueries(sql);

  const search = Effect.fn("MessageRepository.search")(
    (channelId: string, query: string, limit: number) =>
      sql.withTransaction(
        Effect.andThen(
          queries.limitStatementTime(
            Duration.toMillis(SEARCH_STATEMENT_TIMEOUT),
          ),
          queries.search({ channelId, query, limit }),
        ),
      ),
    giveUpOnTimeout,
    call,
  );

  return { search };
});
