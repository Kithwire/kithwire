import { APIError, betterAuth } from "better-auth";
import { Context, Effect, Layer, Option, Redacted } from "effect";
// The one `pg` import of gateway runtime source: Better Auth cannot
// use @effect/sql-pg, so it gets its own pool here and nowhere else.
import pg from "pg";
import { GatewayConfig } from "../../config";
import { operatorAuthOptions } from "./operator-auth-options";

// Better Auth's own connections; it uses at most one at a time per request.
const OPERATOR_POOL_MAX = 2;

// Who a Console session cookie proves: an Operator id, nothing more. Whether
// the Operator is enabled, an owner, or holds roles is Kithwire's to read.
export interface OperatorAuthService {
  // False when CONSOLE_ENABLED=false: no /api/auth, no Console sessions.
  readonly enabled: boolean;
  // Answers a request under /api/auth. Better Auth's refusals are responses;
  // anything it throws is a defect.
  handle(request: Request): Effect.Effect<Response>;
  // The Operator whose valid, unexpired Console session `headers` carry.
  // Never refreshes the session: the Console's own get-session call does.
  operatorOf(headers: Headers): Effect.Effect<Option.Option<string>>;
  // Whether the Cookie header names a Console session cookie at all, valid or
  // not.
  carriesSession(cookieHeader: string | undefined): boolean;
}

export class OperatorAuth extends Context.Service<
  OperatorAuth,
  OperatorAuthService
>()("@kithwire/gateway/auth/OperatorAuth") {
  static readonly layer = Layer.effect(
    OperatorAuth,
    Effect.gen(function* () {
      const config = yield* GatewayConfig;
      const settings = config.console;
      if (!settings.enabled) return DISABLED;
      const pool = yield* acquirePool(Redacted.value(config.databaseUrl));
      return yield* makeOperatorAuth(
        pool,
        operatorAuthOptions({
          baseUrl: settings.publicUrl,
          secret: Redacted.value(settings.authSecret),
          trustedOrigins: settings.trustedOrigins,
          rateLimit: settings.rateLimit,
        }),
      );
    }),
  );
}

const DISABLED: OperatorAuthService = {
  enabled: false,
  handle: () => Effect.die(new Error("The Console is disabled")),
  operatorOf: () => Effect.succeedNone,
  carriesSession: () => false,
};

// Created with the layer and ended with it, after the HTTP server stops.
const acquirePool = (connectionString: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const pool = new pg.Pool({
        connectionString,
        max: OPERATOR_POOL_MAX,
        application_name: "kithwire-operator-auth",
      });
      // An idle connection that breaks is dropped by the pool; the next query
      // that needs one fails and is reported through its request.
      pool.on("error", () => {});
      return pool;
    }),
    (pool) => Effect.promise(() => pool.end()),
  );

// A disabled Operator gets no new Console session (and the Admin API refuses
// any older one).
const refuseDisabled =
  (pool: pg.Pool) =>
  async (session: { readonly userId: string }): Promise<void> => {
    const { rows } = await pool.query<{ disabled: boolean }>(
      "SELECT disabled_at IS NOT NULL AS disabled FROM operators WHERE id = $1",
      [session.userId],
    );
    if (rows[0]?.disabled !== false)
      throw APIError.fromStatus("UNAUTHORIZED", {
        message: "Operator is disabled",
      });
  };

// A successful reset ends every set-password link the Operator still has, so
// a leaked older one cannot take the account over afterwards. Better Auth then
// revokes the Operator's sessions (revokeSessionsOnPasswordReset).
const forgetSetPasswordLinks =
  (pool: pg.Pool) =>
  async ({ user }: { readonly user: { readonly id: string } }) => {
    await pool.query("DELETE FROM operator_verifications WHERE value = $1", [
      user.id,
    ]);
  };

const isRefusal = (error: unknown) =>
  error instanceof APIError &&
  typeof error.statusCode === "number" &&
  error.statusCode < 500;

const makeOperatorAuth = (
  pool: pg.Pool,
  options: ReturnType<typeof operatorAuthOptions>,
) =>
  Effect.gen(function* () {
    const auth = betterAuth({
      ...options,
      database: pool,
      emailAndPassword: {
        ...options.emailAndPassword,
        onPasswordReset: forgetSetPasswordLinks(pool),
      },
      databaseHooks: {
        session: { create: { before: refuseDisabled(pool) } },
      },
    });
    const context = yield* Effect.promise(() => auth.$context);
    const cookieName = context.authCookies.sessionToken.name;
    return {
      enabled: true,
      handle: (request: Request) =>
        Effect.tryPromise({
          try: () => auth.handler(request),
          catch: (error) => error,
        }).pipe(Effect.orDie),
      operatorOf: (headers: Headers) =>
        Effect.tryPromise({
          try: () =>
            auth.api.getSession({ headers, query: { disableRefresh: true } }),
          catch: (error) => error,
        }).pipe(
          Effect.map((found) => Option.fromNullishOr(found?.user.id)),
          Effect.catchIf(isRefusal, () => Effect.succeedNone),
          Effect.orDie,
        ),
      carriesSession: (cookieHeader: string | undefined) =>
        cookieHeader !== undefined &&
        cookieHeader
          .split(";")
          .some((pair) => pair.trim().startsWith(`${cookieName}=`)),
    } satisfies OperatorAuthService;
  });
