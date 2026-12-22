import { Effect, Redacted } from "effect";
import type { SigningKeyObjects } from "../auth/keys";
import { GatewayConfig } from "../config";
import { WebhookEndpointRepository } from "../db/webhook-endpoints";
import { openWebhookSecret, sealWebhookSecret } from "./secrets";

// Webhook signing secrets are sealed under a session signing key,
// so retiring a signing key needs every secret sealed under the active one
// first. A gateway that still runs the previous configuration can seal under
// the old key at any time (a creation, a roll), so resealing is repeated for
// as long as gateways run, and `report` says when a key is no longer needed.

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

// Rotation under `keys`: the gateway's (makeWebhookSecretRotation) or the
// ones `pnpm webhooks:secrets` reads from the environment.
export const webhookSecretRotation = (
  keys: SigningKeyObjects,
  endpoints: WebhookEndpointRepository["Service"],
) => {
  // Seals under the active key every secret that an other, still configured
  // key opens. A secret no configured key opens is left as it is, and so is
  // one changed since it was read (a roll on a gateway still on the previous
  // configuration): `resealed` counts only rows this pass changed, and what
  // still needs another key is `report`'s to say.
  const reseal = Effect.fn("WebhookSecrets.reseal")(function* () {
    const stale = yield* endpoints.sealedUnderOtherKey(keys.active);
    let resealed = 0;
    for (const endpoint of stale) {
      const secret = openWebhookSecret(keys, endpoint.id, {
        kid: endpoint.secret_kid,
        sealed: endpoint.secret_sealed,
      });
      if (secret === undefined) continue;
      const changed = yield* endpoints.reseal(
        endpoint.id,
        endpoint.secret_sealed,
        sealWebhookSecret(keys, endpoint.id, secret),
      );
      if (changed) resealed++;
    }
    return { resealed };
  });

  const report = Effect.fn("WebhookSecrets.report")(function* () {
    const used = yield* endpoints.sealingKeys();
    const sealing = used.map(
      ({ kid, endpoints }): SealingKeyReport => ({
        kid,
        endpoints,
        configured: Object.hasOwn(keys.keys, kid),
        active: kid === keys.active,
      }),
    );
    const count = (keep: (key: SealingKeyReport) => boolean) =>
      sealing.filter(keep).reduce((sum, key) => sum + key.endpoints, 0);
    return {
      active: keys.active,
      keys: sealing,
      unrotated: count((key) => !key.active),
      stranded: count((key) => !key.configured),
    } satisfies SealingReport;
  });

  return { reseal, report };
};

export const makeWebhookSecretRotation = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  return webhookSecretRotation(
    Redacted.value(config.signingKeys),
    yield* WebhookEndpointRepository,
  );
});
