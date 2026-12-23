import { Clock, Effect, Option, Redacted } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  type AdminActor,
  actorLabel,
  adminDecision,
} from "../../auth/admin-access";
import { GatewayConfig } from "../../config";
import {
  PushConfigRepository,
  type PushConfigRow,
} from "../../db/push-configs";
import { PushDeviceRepository } from "../../db/push-devices";
import {
  openPushCredential,
  parseServiceAccount,
  sealPushCredential,
} from "../../push/credentials";
import { PUSH_TIMEOUT } from "../../push/delivery";
import { FcmClient, refused } from "../../push/fcm-client";
import { testMessage } from "../../push/notification";
import { RestApi } from "../api/api";
import { CurrentAdmin } from "../api/admin-authorization";
import type { AdminPushApi } from "../api/admin-push-api";
import type { RequestOf } from "../api/request-of";
import { BadRequest, Forbidden, NotFound } from "../api/rest-errors";
import { recordAudit } from "./admin-audit";

type Request<Name extends keyof (typeof AdminPushApi)["endpoints"]> = RequestOf<
  typeof AdminPushApi,
  Name
>;

const notConfigured = () =>
  new NotFound({ error: "Push is not configured for this Application" });

// As for webhooks: Message content is sent through a Firebase project of
// somebody's choosing only on the word of an actor that may read it.
const contentRefused = () =>
  new Forbidden({
    error:
      "Push with include_content can only be configured by a caller that also holds messages.read",
  });

const readsContent = (actor: AdminActor, app: string) =>
  adminDecision(actor, "messages.read", app).allowed;

const configBody = (config: PushConfigRow) => ({
  project_id: config.project_id,
  client_email: config.client_email,
  enabled: config.enabled,
  include_content: config.include_content,
  updated_by: config.updated_by,
  created_at: config.created_at,
  updated_at: config.updated_at,
  last_sent_at: config.last_sent_at,
  last_error: config.last_error,
  last_error_at: config.last_error_at,
});

// What the audit row of a change records beyond its path: which service
// account sends, and whether it was replaced, never its key.
const recordConfig = (
  config: PushConfigRow,
  more: Readonly<Record<string, string>> = {},
) =>
  recordAudit({
    created: {
      project_id: config.project_id,
      client_email: config.client_email,
      include_content: String(config.include_content),
      enabled: String(config.enabled),
      ...more,
    },
  });

const makeSettings = Effect.gen(function* () {
  const { signingKeys } = yield* GatewayConfig;
  const configs = yield* PushConfigRepository;
  const devices = yield* PushDeviceRepository;

  const status = Effect.fnUntraced(function* (
    app: string,
    config: Option.Option<PushConfigRow>,
  ) {
    return {
      config: Option.getOrNull(Option.map(config, configBody)),
      devices: yield* devices.count(app),
    };
  });

  const credential = Effect.fnUntraced(function* (
    app: string,
    json: string | undefined,
  ) {
    if (json === undefined) return undefined;
    const account = parseServiceAccount(json);
    if ("problem" in account)
      return yield* new BadRequest({ error: account.problem });
    return {
      projectId: account.projectId,
      clientEmail: account.clientEmail,
      ...sealPushCredential(
        Redacted.value(signingKeys),
        app,
        account.privateKey,
      ),
    };
  });

  return {
    get: Effect.fn("PushHandlers.get")(function* ({ params }: Request<"get">) {
      return yield* status(params.app, yield* configs.find(params.app));
    }),
    save: Effect.fn("PushHandlers.save")(function* ({
      params,
      payload,
    }: Request<"save">) {
      const { actor } = yield* CurrentAdmin;
      // Turning push off, and nothing else, is always allowed.
      const onlyDisables =
        payload.enabled === false && Object.keys(payload).length === 1;
      const contentAllowed = onlyDisables || readsContent(actor, params.app);
      if (payload.include_content === true && !contentAllowed)
        return yield* contentRefused();
      const replacement = yield* credential(
        params.app,
        payload.service_account,
      );
      const saved = yield* configs.save(
        params.app,
        {
          credential: replacement,
          enabled: payload.enabled,
          includeContent: payload.include_content,
        },
        { actor: actorLabel(actor), contentAllowed },
      );
      // Nothing was saved: there is no configuration to change, or the one
      // there is sends content.
      if (Option.isNone(saved))
        return Option.isSome(yield* configs.find(params.app))
          ? yield* contentRefused()
          : yield* new BadRequest({
              error: "service_account is required to configure push",
            });
      yield* recordConfig(saved.value, {
        service_account: replacement === undefined ? "kept" : "saved",
      });
      return yield* status(params.app, saved);
    }),
    remove: Effect.fn("PushHandlers.remove")(function* ({
      params,
    }: Request<"remove">) {
      const removed = yield* configs.remove(params.app);
      if (Option.isNone(removed)) return yield* notConfigured();
      yield* recordConfig(removed.value);
    }),
  };
});

const makeTest = Effect.gen(function* () {
  const { signingKeys } = yield* GatewayConfig;
  const configs = yield* PushConfigRepository;
  const devices = yield* PushDeviceRepository;
  const fcm = yield* FcmClient;
  return Effect.fn("PushHandlers.test")(function* ({
    params: { app },
    payload: { user_id: userId },
  }: Request<"test">) {
    const stored = yield* configs.credential(app);
    if (Option.isNone(stored)) return yield* notConfigured();
    const config = stored.value;
    const privateKey = openPushCredential(Redacted.value(signingKeys), app, {
      kid: config.credential_kid,
      sealed: config.credential_sealed,
    });
    const reachable = yield* devices.reachable(app, userId);
    const results = yield* Effect.forEach(
      reachable,
      Effect.fnUntraced(function* ({ id, token, platform }) {
        const outcome = yield* Effect.result(
          privateKey === undefined
            ? refused("credentials_unavailable")
            : fcm
                .send({
                  applicationId: app,
                  generation: config.generation,
                  account: {
                    projectId: config.project_id,
                    clientEmail: config.client_email,
                    privateKey,
                  },
                  message: testMessage(token, platform, {
                    applicationId: app,
                    userId,
                  }),
                })
                .pipe(
                  Effect.timeoutOrElse({
                    duration: PUSH_TIMEOUT,
                    orElse: () => refused("timeout"),
                  }),
                ),
        );
        if (outcome._tag === "Success") return { platform, error: null };
        const { reason } = outcome.failure;
        if (reason === "unregistered") yield* devices.forget(id, token);
        return { platform, error: reason };
      }),
      { concurrency: "unbounded" },
    );
    // The page shows how push fares: a test counts, as any push does.
    const at = new Date(yield* Clock.currentTimeMillis);
    const failure = results.find(
      ({ error }) => error !== null && error !== "unregistered",
    );
    if (failure?.error != null)
      yield* configs.failed(app, config.generation, at, failure.error);
    else if (results.some(({ error }) => error === null))
      yield* configs.sent(app, config.generation, at);
    return { devices: results };
  });
});

export const PushHandlers = HttpApiBuilder.group(RestApi, "push", (handlers) =>
  Effect.map(
    Effect.all({ settings: makeSettings, test: makeTest }),
    ({ settings, test }) => handlers.handleAll({ ...settings, test }),
  ),
);
