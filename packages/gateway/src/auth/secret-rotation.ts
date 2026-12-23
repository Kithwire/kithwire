import { Effect } from "effect";
import type { SigningKeyObjects } from "./keys";
import type { SealedSecret } from "./sealed-secrets";

// Sealed secrets (sealed-secrets.ts) are sealed under a session signing key,
// so retiring a signing key needs every secret sealed under the active one
// first. A gateway that still runs the previous configuration can seal under
// the old key at any time, so resealing is repeated for as long as gateways
// run, and `report` says when a key is no longer needed.

export interface SealingKeyReport {
  readonly kid: string;
  // Secrets sealed under this key.
  readonly secrets: number;
  // Whether this process has the key: without it those secrets do not open.
  readonly configured: boolean;
  readonly active: boolean;
}

export interface SealingReport {
  readonly active: string;
  readonly keys: ReadonlyArray<SealingKeyReport>;
  // Secrets not sealed under the active key: a key other than the active one
  // is still needed for them. Zero means every other key can be retired.
  readonly unrotated: number;
  // Of those, the ones sealed under a key that is not configured.
  readonly stranded: number;
}

// Where one kind of secret is stored, and how it is sealed.
export interface SecretStore {
  // The secrets sealed under a key other than `kid`, by the row they are in.
  sealedUnderOtherKey(
    kid: string,
  ): Effect.Effect<ReadonlyArray<SealedSecret & { readonly id: string }>>;
  // How many are sealed under each key, deployment-wide.
  sealingKeys(): Effect.Effect<
    ReadonlyArray<{ readonly kid: string; readonly secrets: number }>
  >;
  // False when the secret changed since it was read: not resealed.
  reseal(
    id: string,
    from: string,
    secret: SealedSecret,
  ): Effect.Effect<boolean>;
  open(
    keys: SigningKeyObjects,
    id: string,
    sealed: SealedSecret,
  ): string | undefined;
  seal(keys: SigningKeyObjects, id: string, secret: string): SealedSecret;
}

export const secretRotation = (keys: SigningKeyObjects, store: SecretStore) => {
  // Seals under the active key every secret that an other, still configured
  // key opens. A secret no configured key opens is left as it is, and so is
  // one changed since it was read: `resealed` counts only rows this pass
  // changed, and what still needs another key is `report`'s to say.
  const reseal = Effect.fn("SecretRotation.reseal")(function* () {
    const stale = yield* store.sealedUnderOtherKey(keys.active);
    let resealed = 0;
    for (const { id, ...sealed } of stale) {
      const secret = store.open(keys, id, sealed);
      if (secret === undefined) continue;
      if (yield* store.reseal(id, sealed.sealed, store.seal(keys, id, secret)))
        resealed++;
    }
    return { resealed };
  });

  const report = Effect.fn("SecretRotation.report")(function* () {
    const used = yield* store.sealingKeys();
    const sealing = used.map(
      ({ kid, secrets }): SealingKeyReport => ({
        kid,
        secrets,
        configured: Object.hasOwn(keys.keys, kid),
        active: kid === keys.active,
      }),
    );
    const count = (keep: (key: SealingKeyReport) => boolean) =>
      sealing.filter(keep).reduce((sum, key) => sum + key.secrets, 0);
    return {
      active: keys.active,
      keys: sealing,
      unrotated: count((key) => !key.active),
      stranded: count((key) => !key.configured),
    } satisfies SealingReport;
  });

  return { reseal, report };
};
