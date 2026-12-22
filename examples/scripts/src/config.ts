import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

// The one place the example backend reads its environment (repo-root .env first).
dotenv.config({
  path: resolve(fileURLToPath(new URL("../../../", import.meta.url)), ".env"),
  quiet: true,
});
const env = process.env;

export const config = {
  gatewayUrl: env["KITHWIRE_GATEWAY_URL"] ?? "http://localhost:3100",
  applicationId: env["KITHWIRE_APPLICATION_ID"] ?? "demo",
  // An API key of the application; without one, the key `pnpm seed` creates
  // and keeps in the ignored examples/backend-api-key.json.
  apiKey: env["KITHWIRE_API_KEY"] || undefined,
  databaseUrl: env["DATABASE_URL"],
  tokenBackendUrl: env["KITHWIRE_TOKEN_BACKEND_URL"] ?? "http://localhost:3001",
  tokenBackendPort: Number(env["KITHWIRE_TOKEN_BACKEND_PORT"] ?? 3001),
  corsOrigins: (
    env["CORS_ORIGINS"] ?? "http://localhost:3000,http://127.0.0.1:3000"
  ).split(","),
};

export function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} is required by the example backend`);
  return value;
}
