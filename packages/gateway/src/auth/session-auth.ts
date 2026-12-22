import { Clock, Context, Effect, Layer, Redacted, Schema } from "effect";
import { GatewayConfig } from "../config";
import { SessionRepository } from "../db/sessions";
import { decodeSessionToken } from "./keys";
import type { SessionPrincipal } from "./policy";

export class AuthDenied extends Schema.TaggedError<AuthDenied>()("AuthDenied", {
  status: Schema.Literals([401, 403, 404]),
  reason: Schema.String,
}) {}

const invalidSession = () =>
  new AuthDenied({ status: 401, reason: "Invalid or inactive session" });

export class SessionAuth extends Context.Service<
  SessionAuth,
  {
    // The principal a token names, from its signature and claims alone. The
    // caller still checks the session in Postgres (Access.require does).
    decode(token: string): Effect.Effect<SessionPrincipal, AuthDenied>;
    // The principal of a token whose session is active in Postgres.
    verify(token: string): Effect.Effect<SessionPrincipal, AuthDenied>;
  }
>()("@kithwire/gateway/auth/SessionAuth") {
  static readonly layer = Layer.effect(
    SessionAuth,
    Effect.gen(function* () {
      const config = yield* GatewayConfig;
      const sessions = yield* SessionRepository;
      const decode = Effect.fn("SessionAuth.decode")(function* (token: string) {
        const now = yield* Clock.currentTimeMillis;
        const principal = decodeSessionToken(
          token,
          Redacted.value(config.signingKeys),
          Math.floor(now / 1000),
        );
        if (!principal) return yield* invalidSession();
        return principal;
      });
      return SessionAuth.of({
        decode,
        verify: Effect.fn("SessionAuth.verify")(function* (token: string) {
          const principal = yield* decode(token);
          const active = yield* sessions.active(
            principal,
            yield* Clock.currentTimeMillis,
          );
          if (!active) return yield* invalidSession();
          return principal;
        }),
      });
    }),
  );
}
