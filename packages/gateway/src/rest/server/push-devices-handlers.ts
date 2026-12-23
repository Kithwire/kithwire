import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { PushDeviceRepository } from "../../db/push-devices";
import { RateLimiters } from "../../rate-limit/rate-limiters";
import { RestApi } from "../api/api";
import { CurrentUser } from "../api/authorization";
import { TooManyRequests } from "../api/rest-errors";

export const PushDevicesHandlers = HttpApiBuilder.group(
  RestApi,
  "pushDevices",
  Effect.fn("PushDevicesHandlers")(function* (handlers) {
    const devices = yield* PushDeviceRepository;
    const limits = yield* RateLimiters;
    const admitted = Effect.gen(function* () {
      const principal = yield* CurrentUser;
      if (!(yield* limits.pushDevice(principal)))
        return yield* new TooManyRequests({ error: "Rate limit exceeded" });
      return principal;
    });
    return handlers
      .handle(
        "register",
        Effect.fn("PushDevicesHandlers.register")(function* ({ payload }) {
          yield* devices.register(yield* admitted, payload);
          return { ok: true as const };
        }),
      )
      .handle(
        "unregister",
        Effect.fn("PushDevicesHandlers.unregister")(function* ({ payload }) {
          yield* devices.remove(yield* admitted, payload.token);
          return { ok: true as const };
        }),
      );
  }),
);
