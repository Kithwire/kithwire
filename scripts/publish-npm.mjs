#!/usr/bin/env node
// Publishes all public @kithwire/* JS/TS packages to npmjs.com in dependency order.
// Uses `pnpm pack` (so `workspace:*` specs resolve to exact lockstep versions)
// followed by `npm publish <tarball> --access public --provenance` (which supports
// both bootstrap NPM_TOKEN auth and npm >= 11.5.1 GitHub OIDC Trusted Publishers).
//
// Usage:
//   node scripts/publish-npm.mjs [--dry-run] [--tag vX.Y.Z]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkVersions } from "./version.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// Dependency order: chat-core first so chat-react and chat-react-native can
// resolve their exact @kithwire/chat-core dependency immediately on npmjs.com.
const PUBLISH_ORDER = [
  { dir: "packages/core", name: "@kithwire/chat-core" },
  { dir: "packages/react", name: "@kithwire/chat-react" },
  { dir: "packages/react-native", name: "@kithwire/chat-react-native" },
  { dir: "packages/server", name: "@kithwire/server" },
];

function isAlreadyPublished(name, version, env) {
  try {
    const out = execFileSync("npm", ["view", `${name}@${version}`, "version"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return out === version;
  } catch {
    return false;
  }
}

function packTarball(pkgDir, destDir) {
  const stdout = execFileSync("pnpm", ["pack", "--pack-destination", destDir], {
    cwd: resolve(REPO_ROOT, pkgDir),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tgzPath = stdout
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  assert.ok(
    tgzPath && tgzPath.endsWith(".tgz"),
    `Expected .tgz from pnpm pack in ${pkgDir}`,
  );
  return tgzPath;
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const tagIdx = args.indexOf("--tag");
  const tagArg = tagIdx !== -1 ? args[tagIdx + 1] : undefined;

  const { version } = checkVersions(REPO_ROOT, tagArg ? { tag: tagArg } : {});
  const distTag = version.includes("-") ? "next" : "latest";
  const token = process.env.NPM_TOKEN?.trim() || "";
  const oidcEnabled = process.env.NPM_OIDC_ENABLED === "true";

  if (!dryRun && !token && !oidcEnabled) {
    console.log(
      "Skipping npm publish: neither NPM_TOKEN nor NPM_OIDC_ENABLED=true is configured in the release environment.",
    );
    return;
  }

  const tempDir = mkdtempSync(join(tmpdir(), "kithwire-npm-publish-"));
  try {
    const publishEnv = { ...process.env };
    delete publishEnv.NPM_TOKEN;
    if (token) {
      const npmrcPath = join(tempDir, ".npmrc");
      writeFileSync(
        npmrcPath,
        `//registry.npmjs.org/:_authToken=${token}\nregistry=https://registry.npmjs.org/\n`,
        { mode: 0o600 },
      );
      publishEnv.NPM_CONFIG_USERCONFIG = npmrcPath;
    }

    const useProvenance = process.env.GITHUB_ACTIONS === "true";

    for (const pkg of PUBLISH_ORDER) {
      if (!dryRun && isAlreadyPublished(pkg.name, version, publishEnv)) {
        console.log(
          `↷ ${pkg.name}@${version} is already published on npmjs.com; skipping.`,
        );
        continue;
      }

      const tgzPath = packTarball(pkg.dir, tempDir);
      const publishArgs = [
        "publish",
        tgzPath,
        "--access",
        "public",
        "--tag",
        distTag,
        "--registry",
        "https://registry.npmjs.org",
      ];
      if (useProvenance) publishArgs.push("--provenance");
      if (dryRun) publishArgs.push("--dry-run");

      console.log(
        `${dryRun ? "[dry-run] " : ""}Publishing ${pkg.name}@${version} (dist-tag: ${distTag})...`,
      );
      execFileSync("npm", publishArgs, {
        cwd: REPO_ROOT,
        env: publishEnv,
        stdio: "inherit",
      });
      console.log(`✔ ${dryRun ? "[dry-run] " : ""}${pkg.name}@${version}`);
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
