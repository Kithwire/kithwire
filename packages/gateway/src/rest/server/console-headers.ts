import { createHash } from "node:crypto";
import { Effect, FileSystem, Path } from "effect";

// Headers of the Console's static files (rest/server/console-route.ts).

// Next names everything under _next/static by content hash.
export const IMMUTABLE = "public, max-age=31536000, immutable";
// Pages and their RSC payloads name the current build's assets: revalidate.
export const REVALIDATE = "no-cache";

// Next's static export bootstraps each page with inline
// `self.__next_f.push(...)` scripts. The policy allows exactly those, by hash,
// instead of 'unsafe-inline': the Console renders end users' messages to
// privileged Operators. Style attributes stay allowed (the SDK's components set
// CSS variables inline). Images and media may come from object storage's
// presigned URLs and the web links messages carry; requests go to this origin
// only, which is where the Console finds the Admin API when the gateway
// serves it.
const policy = (scriptHashes: ReadonlyArray<string>) =>
  [
    "default-src 'self'",
    `script-src 'self'${scriptHashes.map((hash) => ` 'sha256-${hash}'`).join("")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' blob: https: http:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;

// The SHA-256 of every inline script's text, as CSP hash sources.
export const inlineScriptHashes = (html: string): ReadonlyArray<string> =>
  Array.from(html.matchAll(INLINE_SCRIPT), ([, script]) =>
    createHash("sha256")
      .update(script ?? "")
      .digest("base64"),
  );

// `Referrer-Policy: same-origin`: a Console page's address is sent in a
// `Referer` only to the deployment's own origin, never to another site. A
// set-password token is in none at all: it arrives in the URL fragment, which
// is part of no `Referer`, and the page clears it from the address.
export interface PageHeaders {
  readonly "Content-Security-Policy": string;
  readonly "Referrer-Policy": "same-origin";
  readonly "X-Frame-Options": "DENY";
}

// One policy for every page of the export: the union of its pages' inline
// scripts, read once at startup (a rebuilt Console needs a restart, which a
// deployment does anyway).
export const makePageHeaders = Effect.fn("ConsoleRoute.pageHeaders")(function* (
  root: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pages = (yield* fileSystem.readDirectory(root, { recursive: true }))
    .filter((file) => file.endsWith(".html"))
    .sort();
  const hashes = new Set<string>();
  for (const page of pages) {
    const html = yield* fileSystem.readFileString(path.join(root, page));
    for (const hash of inlineScriptHashes(html)) hashes.add(hash);
  }
  return {
    "Content-Security-Policy": policy([...hashes]),
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY",
  } satisfies PageHeaders;
});
