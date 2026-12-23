import { Effect, Redacted } from "effect";
import type { SigningKeyObjects } from "../auth/keys";
import { secretRotation } from "../auth/secret-rotation";
import { GatewayConfig } from "../config";
import { WebhookEndpointRepository } from "../db/webhook-endpoints";
import { openWebhookSecret, sealWebhookSecret } from "./secrets";

export interface SealingKeyReport {
  readonly kid: string;
  // Endpoints whose secret is sealed under this key.
  readonly endpoints: number;
  // Whether this process has the key: without it those secrets do not open.
  readonly configured: boolean;
  readonly active: boolean;
}

export interface SealingReport {
  readonly active: string;
  readonly keys: ReadonlyArray<SealingKeyReport>;
  // Endpoints not sealed under the active key: a key other than the active
  // one is still needed for them. Zero means every other key can be retired.
  readonly unrotated: number;
  // Of those, the ones sealed under a key that is not configured: their
  // deliveries fail (`secret_unavailable`) until the secret is rolled.
  readonly stranded: number;
}

// Rotation of webhook signing secrets under `keys`: the gateway's
// (makeWebhookSecretRotation) or the ones `pnpm webhooks:secrets` reads from
// the environment.
export const webhookSecretRotation = (
  keys: SigningKeyObjects,
  endpoints: WebhookEndpointRepository["Service"],
) => {
  const { reseal, report } = secretRotation(keys, {
    sealedUnderOtherKey: (kid) =>
      Effect.map(endpoints.sealedUnderOtherKey(kid), (rows) =>
        rows.map((row) => ({
          id: row.id,
          kid: row.secret_kid,
          sealed: row.secret_sealed,
        })),
      ),
    sealingKeys: () =>
      Effect.map(endpoints.sealingKeys(), (used) =>
        used.map(({ kid, endpoints: secrets }) => ({ kid, secrets })),
      ),
    reseal: endpoints.reseal,
    open: openWebhookSecret,
    seal: sealWebhookSecret,
  });
  return {
    reseal,
    report: () =>
      Effect.map(
        report(),
        (sealing): SealingReport => ({
          ...sealing,
          keys: sealing.keys.map(({ secrets, ...key }) => ({
            ...key,
            endpoints: secrets,
          })),
        }),
      ),
  };
};

export const makeWebhookSecretRotation = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  return webhookSecretRotation(
    Redacted.value(config.signingKeys),
    yield* WebhookEndpointRepository,
  );
});
