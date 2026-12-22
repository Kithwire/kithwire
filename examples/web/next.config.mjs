import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
// The client-safe seed: identities and channels, never a session token.
const seedPath = resolve(__dirname, "../seed-public.json");

if (!existsSync(seedPath)) {
  throw new Error(
    `Missing ${seedPath}. Run 'pnpm seed' from the repo root first.`,
  );
}

const seed = JSON.parse(readFileSync(seedPath, "utf8"));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep the development badge from covering the mobile attachment button.
  devIndicators: false,
  // `@kithwire/chat-react` and `@kithwire/chat-core` are workspace packages
  // shipped as pre-built ESM+CJS dists. `transpilePackages` tells Next
  // to put them through the app's own module pipeline, which respects
  // "use client" boundaries and the react-server export condition
  // correctly. Without this, Next's server bundler can resolve `react`
  // to the `react-server` build when evaluating the SDK's CJS entry,
  // which crashes prerender with "Cannot read properties of null
  // (reading 'useRef')" because the react-server build doesn't expose
  // client-only hooks.
  transpilePackages: [
    "@kithwire/chat-core",
    "@kithwire/chat-react",
    "@kithwire/example-shared",
  ],
  env: {
    // Sessions come from the example backend at runtime, never from this blob.
    NEXT_PUBLIC_KITHWIRE_SEED: JSON.stringify(seed),
  },
  // Silence the monorepo-root lockfile warning — our lockfile is at the
  // repo root, not in examples/web/.
  outputFileTracingRoot: resolve(__dirname, "../.."),
};

export default nextConfig;
