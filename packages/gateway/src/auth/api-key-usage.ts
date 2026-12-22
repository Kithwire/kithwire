import { Clock, Context, Duration, Effect, FiberSet, Layer } from "effect";
import { ApiKeyRepository } from "../db/api-keys";
import { logFailureCause } from "../observability/failure-cause";

// api_keys.last_used_at is written at most this often per key and gateway.
export const LAST_USED_INTERVAL = Duration.minutes(1);
const INTERVAL_MS = Duration.toMillis(LAST_USED_INTERVAL);
// Past this many remembered keys, those not written within the interval are
// forgotten, and then the oldest. Keys are few; this only bounds a
// pathological deployment, which may then write a key more than once a
// minute.
const MAX_REMEMBERED_KEYS = 10_000;

const makeApiKeyUsage = (maxRememberedKeys: number) =>
  Effect.gen(function* () {
    const keys = yield* ApiKeyRepository;
    // Pending writes are interrupted when the layer's scope closes.
    const writes = yield* FiberSet.make();
    // Key id → when this gateway last wrote (or is writing) its
    // last_used_at, oldest first.
    const written = new Map<string, number>();

    const makeRoom = (now: number) => {
      for (const [keyId, at] of written)
        if (now - at >= INTERVAL_MS) written.delete(keyId);
      for (const keyId of written.keys()) {
        if (written.size < maxRememberedKeys) break;
        written.delete(keyId);
      }
    };

    const record = Effect.fnUntraced(function* (keyId: string) {
      const now = yield* Clock.currentTimeMillis;
      const last = written.get(keyId);
      if (last !== undefined && now - last < INTERVAL_MS) return;
      written.delete(keyId);
      if (written.size >= maxRememberedKeys) makeRoom(now);
      // Marked before the write, so concurrent requests write once; a
      // failed write is unmarked, and the key's next request retries it.
      written.set(keyId, now);
      yield* FiberSet.run(
        writes,
        keys.touch(keyId).pipe(
          Effect.catchCause((cause) => {
            if (written.get(keyId) === now) written.delete(keyId);
            return logFailureCause("API key last use write failed", cause);
          }),
        ),
      );
    });

    return ApiKeyUsage.of({ record, settled: FiberSet.awaitEmpty(writes) });
  });

// Records that an API key authenticated, off the request's path: the write
// runs in a fiber the layer owns, and a failed write is logged, never the
// request's answer.
export class ApiKeyUsage extends Context.Service<
  ApiKeyUsage,
  {
    record(keyId: string): Effect.Effect<void>;
    // Waits until no write is pending.
    readonly settled: Effect.Effect<void>;
  }
>()("@kithwire/gateway/auth/ApiKeyUsage") {
  static readonly layerWith = (maxRememberedKeys: number) =>
    Layer.effect(ApiKeyUsage, makeApiKeyUsage(maxRememberedKeys));
  static readonly layer = ApiKeyUsage.layerWith(MAX_REMEMBERED_KEYS);
}
