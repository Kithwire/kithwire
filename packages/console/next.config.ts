import type { NextConfig } from "next";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// A static single-page export served by the gateway under /console. There is
// no Console server: no route handlers, middleware or server-side fetching.
const nextConfig: NextConfig = {
  output: "export",
  basePath: "/console",
  trailingSlash: true,
  devIndicators: false,
  images: { unoptimized: true },
  // The SDK packages ship pre-built ESM+CJS; transpiling them keeps their
  // "use client" boundary intact during prerender (see examples/web).
  transpilePackages: ["@kithwire/chat-core", "@kithwire/chat-react"],
  outputFileTracingRoot: resolve(here, "../.."),
};

export default nextConfig;
