import { createPrivateKey } from "node:crypto";
import { Effect, Redacted } from "effect";
import type { SigningKeyObjects } from "../auth/keys";
import { secretRotation } from "../auth/secret-rotation";
import { type SealedSecret, secretSealer } from "../auth/sealed-secrets";
import { GatewayConfig } from "../config";
import { PushConfigRepository } from "../db/push-configs";

// What the gateway keeps of a Firebase service account: enough to sign
// access-token requests and to name the project it sends through.
export interface ServiceAccount {
  readonly projectId: string;
  readonly clientEmail: string;
  // PEM.
  readonly privateKey: string;
}

// The file the Firebase console downloads is about 2.4 KB.
export const SERVICE_ACCOUNT_MAX = 16_384;

const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const CLIENT_EMAIL = /^[A-Za-z0-9._-]{1,128}@[a-z0-9.-]{1,128}$/;

const isRsaKey = (pem: string) => {
  try {
    return createPrivateKey(pem).asymmetricKeyType === "rsa";
  } catch {
    return false;
  }
};

// The service account in the JSON file Firebase downloads, or what is wrong
// with it, in words that never repeat any of it. The URLs in the file are
// ignored: tokens come from Google's own endpoint (fcm-client.ts), so a file
// cannot point the gateway anywhere else.
export const parseServiceAccount = (
  json: string,
): ServiceAccount | { readonly problem: string } => {
  let file: unknown;
  try {
    file = JSON.parse(json);
  } catch {
    return { problem: "service_account is not valid JSON" };
  }
  if (typeof file !== "object" || file === null)
    return { problem: "service_account is not a JSON object" };
  const { type, project_id, client_email, private_key } = file as Record<
    string,
    unknown
  >;
  if (type !== "service_account")
    return {
      problem:
        'service_account must be a service account key file ("type": "service_account"), not google-services.json or GoogleService-Info.plist',
    };
  if (typeof project_id !== "string" || !PROJECT_ID.test(project_id))
    return { problem: "service_account has no valid project_id" };
  if (typeof client_email !== "string" || !CLIENT_EMAIL.test(client_email))
    return { problem: "service_account has no valid client_email" };
  if (typeof private_key !== "string" || !isRsaKey(private_key))
    return { problem: "service_account has no valid RSA private_key" };
  return {
    projectId: project_id,
    clientEmail: client_email,
    privateKey: private_key,
  };
};

const sealer = secretSealer("kithwire/push-credential/v1");

// The private key as stored, bound to the Application it is for.
export const sealPushCredential = (
  keys: SigningKeyObjects,
  applicationId: string,
  privateKey: string,
): SealedSecret => sealer.seal(keys, applicationId, privateKey);

export const openPushCredential = (
  keys: SigningKeyObjects,
  applicationId: string,
  sealed: SealedSecret,
): string | undefined => sealer.open(keys, applicationId, sealed);

// Rotation of Firebase private keys under `keys`: the gateway's, or the ones
// `pnpm webhooks:secrets` reads from the environment.
export const pushCredentialRotation = (
  keys: SigningKeyObjects,
  configs: PushConfigRepository["Service"],
) =>
  secretRotation(keys, {
    sealedUnderOtherKey: configs.sealedUnderOtherKey,
    sealingKeys: configs.sealingKeys,
    reseal: configs.reseal,
    open: openPushCredential,
    seal: sealPushCredential,
  });

export const makePushCredentialRotation = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  return pushCredentialRotation(
    Redacted.value(config.signingKeys),
    yield* PushConfigRepository,
  );
});
