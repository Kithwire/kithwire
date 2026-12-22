import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

export function readEnvironment(
  environment = process.env,
  envFile = resolve(".env"),
) {
  let local = {};
  try {
    local = parseEnv(readFileSync(envFile, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // Like Compose and gateway dotenv loading, even an explicitly empty export
  // suppresses .env. rustfsConfig then applies the same credential/bucket fallbacks.
  return { ...local, ...environment };
}

export function rustfsConfig(environment) {
  const endpoint = new URL(environment.S3_ENDPOINT || "http://localhost:9000");
  if (
    !["http:", "https:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error(
      "S3_ENDPOINT must be an HTTP(S) URL without credentials, query or fragment",
    );
  }
  const timeoutMs = Number(environment.KITHWIRE_STORAGE_TIMEOUT_MS || 60_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
    throw new Error("KITHWIRE_STORAGE_TIMEOUT_MS must be between 1 and 300000");
  }
  return {
    endpoint: endpoint.href.replace(/\/$/, ""),
    region: environment.S3_REGION || "us-east-1",
    accessKeyId:
      environment.S3_ACCESS_KEY ||
      environment.RUSTFS_ACCESS_KEY ||
      environment.RUSTFS_ROOT_USER ||
      "rustfsadmin",
    secretAccessKey:
      environment.S3_SECRET_KEY ||
      environment.RUSTFS_SECRET_KEY ||
      environment.RUSTFS_ROOT_PASSWORD ||
      "rustfsadmin",
    bucket: environment.S3_BUCKET || "kithwire-uploads",
    timeoutMs,
  };
}
