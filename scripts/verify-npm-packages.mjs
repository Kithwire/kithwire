#!/usr/bin/env node
// Packs all publishable JS/TS packages with `pnpm pack` and verifies:
//   1. Package metadata (public, provenance, Apache-2.0, repo URL, lockstep version)
//   2. Zero `workspace:` protocol leaks in packed dependencies
//   3. Zero test files (__tests__, *.test.*) leaked into tarballs
//   4. Every path referenced by main/module/types/react-native/exports/sideEffects exists
//   5. Clean-room ESM & CJS runtime imports + TypeScript checks under `bundler` & `nodenext`
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkVersions } from "./version.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const PUBLISHABLE_PACKAGES = [
  { dir: "packages/core", name: "@kithwire/chat-core" },
  { dir: "packages/react", name: "@kithwire/chat-react" },
  { dir: "packages/react-native", name: "@kithwire/chat-react-native" },
  { dir: "packages/server", name: "@kithwire/server" },
];

function collectExportPaths(value, out = []) {
  if (typeof value === "string") {
    out.push(value);
  } else if (value && typeof value === "object") {
    for (const child of Object.values(value)) {
      collectExportPaths(child, out);
    }
  }
  return out;
}

function normalizeTarPath(relPath) {
  return `package/${relPath.replace(/^\.\//, "")}`;
}

function packPackage(pkgDir, destDir) {
  const stdout = execFileSync("pnpm", ["pack", "--pack-destination", destDir], {
    cwd: resolve(REPO_ROOT, pkgDir),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = stdout
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const tgzPath = lines.at(-1);
  assert.ok(
    tgzPath && tgzPath.endsWith(".tgz"),
    `Expected .tgz path from pnpm pack in ${pkgDir}, got:\n${stdout}`,
  );
  return tgzPath;
}

function inspectTarball(tgzPath, expectedName, expectedVersion) {
  const fileList = execFileSync("tar", ["-tzf", tgzPath], { encoding: "utf8" })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const files = new Set(fileList);

  assert.ok(
    files.has("package/package.json"),
    `${expectedName}: missing package.json`,
  );
  assert.ok(
    files.has("package/README.md"),
    `${expectedName}: missing README.md`,
  );

  const leakedTests = fileList.filter(
    (f) => f.includes("__tests__") || /\.test\.[cm]?[jt]sx?$/.test(f),
  );
  assert.deepEqual(
    leakedTests,
    [],
    `${expectedName}: test files leaked into tarball: ${leakedTests.join(", ")}`,
  );

  const pkg = JSON.parse(
    execFileSync("tar", ["-xOzf", tgzPath, "package/package.json"], {
      encoding: "utf8",
    }),
  );

  assert.equal(pkg.name, expectedName);
  assert.equal(
    pkg.version,
    expectedVersion,
    `${expectedName}: version mismatch`,
  );
  assert.notEqual(pkg.private, true, `${expectedName}: must not be private`);
  assert.equal(
    pkg.publishConfig?.access,
    "public",
    `${expectedName}: publishConfig.access must be "public"`,
  );
  assert.equal(
    pkg.publishConfig?.provenance,
    true,
    `${expectedName}: publishConfig.provenance must be true`,
  );
  assert.equal(
    pkg.license,
    "Apache-2.0",
    `${expectedName}: license must be Apache-2.0`,
  );
  assert.equal(
    pkg.repository?.url,
    "git+https://github.com/Kithwire/kithwire.git",
    `${expectedName}: repository.url must point to Kithwire/kithwire`,
  );

  for (const field of [
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const deps = pkg[field] ?? {};
    for (const [dep, spec] of Object.entries(deps)) {
      assert.ok(
        !String(spec).startsWith("workspace:"),
        `${expectedName}: unresolved workspace spec in ${field}.${dep}: ${spec}`,
      );
    }
  }

  const referenced = [];
  for (const key of ["main", "module", "types", "react-native"]) {
    if (typeof pkg[key] === "string") referenced.push(pkg[key]);
  }
  if (Array.isArray(pkg.sideEffects)) {
    referenced.push(...pkg.sideEffects);
  }
  if (pkg.exports) {
    collectExportPaths(pkg.exports, referenced);
  }

  for (const ref of referenced) {
    if (ref.includes("*")) continue;
    const tarPath = normalizeTarPath(ref);
    assert.ok(
      files.has(tarPath),
      `${expectedName}: referenced file "${ref}" (${tarPath}) missing from tarball`,
    );
  }

  if (expectedName === "@kithwire/chat-react") {
    const css = execFileSync(
      "tar",
      ["-xOzf", tgzPath, "package/dist/styles.css"],
      {
        encoding: "utf8",
      },
    );
    assert.ok(
      css.includes("--color-kithwire-"),
      "@kithwire/chat-react: dist/styles.css missing design tokens",
    );
  }

  if (expectedName === "@kithwire/chat-react-native") {
    assert.ok(
      pkg.peerDependencies?.["react-native"],
      "@kithwire/chat-react-native: missing react-native peerDependency",
    );
  }

  return { pkg, fileCount: fileList.length };
}

async function runConsumerSmokeTests(tarballs, tempDir) {
  const consumerDir = join(tempDir, "consumer");
  const scopeDir = join(consumerDir, "node_modules", "@kithwire");
  mkdirSync(scopeDir, { recursive: true });

  // Symlink external dependencies from the workspace root so the smoke test
  // runs completely offline while loading ONLY the packed @kithwire tarballs.
  const externalDeps = [
    "@base-ui",
    "@types",
    "fast-check",
    "react",
    "react-dom",
    "react-native",
    "uuid",
  ];
  for (const dep of externalDeps) {
    const src = join(REPO_ROOT, "node_modules", dep);
    const dst = join(consumerDir, "node_modules", dep);
    symlinkSync(src, dst);
  }

  for (const { name, tgzPath } of tarballs) {
    const shortName = name.split("/")[1];
    const pkgDir = join(scopeDir, shortName);
    mkdirSync(pkgDir, { recursive: true });
    execFileSync("tar", [
      "-xzf",
      tgzPath,
      "--strip-components=1",
      "-C",
      pkgDir,
    ]);
  }

  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify(
      { name: "consumer-smoke", private: true, type: "module" },
      null,
      2,
    ),
  );

  // 1. Runtime ESM & CJS checks for Node-runnable packages
  const coreEsm = await import(
    pathToFileURL(join(scopeDir, "chat-core", "dist", "index.mjs")).href
  );
  assert.equal(typeof coreEsm.ChatClientImpl, "function");
  assert.equal(typeof coreEsm.messageReducer, "function");

  const coreTestingEsm = await import(
    pathToFileURL(join(scopeDir, "chat-core", "dist", "testing", "index.mjs"))
      .href
  );
  assert.equal(typeof coreTestingEsm.FakeChatClient, "function");

  const serverEsm = await import(
    pathToFileURL(join(scopeDir, "server", "dist", "index.mjs")).href
  );
  assert.equal(typeof serverEsm.createKithwireServer, "function");

  const webhooksEsm = await import(
    pathToFileURL(join(scopeDir, "server", "dist", "webhooks.mjs")).href
  );
  assert.equal(typeof webhooksEsm.verifyWebhookSignature, "function");

  const req = createRequire(join(consumerDir, "package.json"));
  const coreCjs = req("@kithwire/chat-core");
  assert.equal(typeof coreCjs.ChatClientImpl, "function");
  const serverCjs = req("@kithwire/server");
  assert.equal(typeof serverCjs.createKithwireServer, "function");
  const webhooksCjs = req("@kithwire/server/webhooks");
  assert.equal(typeof webhooksCjs.verifyWebhookSignature, "function");

  // 2. TypeScript consumer checks under both `bundler` and `nodenext`
  writeFileSync(
    join(consumerDir, "smoke.ts"),
    `import { ChatClientImpl, type Message } from "@kithwire/chat-core";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { KithwireChannel, KithwireChatProvider, createKithwireClient } from "@kithwire/chat-react";
import { KithwireChannel as RNChannel, createKithwireClient as createRNClient } from "@kithwire/chat-react-native";
import { createKithwireServer } from "@kithwire/server";
import { verifyWebhookSignature } from "@kithwire/server/webhooks";

export type Check = [
  typeof ChatClientImpl,
  typeof FakeChatClient,
  Message,
  typeof KithwireChannel,
  typeof KithwireChatProvider,
  typeof createKithwireClient,
  typeof RNChannel,
  typeof createRNClient,
  typeof createKithwireServer,
  typeof verifyWebhookSignature,
];
`,
  );

  const tscBin = join(REPO_ROOT, "node_modules", ".bin", "tsc");
  for (const mode of [
    { name: "bundler", module: "ESNext", moduleResolution: "bundler" },
    { name: "nodenext", module: "NodeNext", moduleResolution: "NodeNext" },
  ]) {
    const tsconfigPath = join(consumerDir, `tsconfig.${mode.name}.json`);
    writeFileSync(
      tsconfigPath,
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: mode.module,
            moduleResolution: mode.moduleResolution,
            jsx: "react-jsx",
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ["smoke.ts"],
        },
        null,
        2,
      ),
    );
    execFileSync(tscBin, ["-p", tsconfigPath], {
      cwd: consumerDir,
      stdio: "pipe",
    });
  }
}

async function main() {
  const { version } = checkVersions(REPO_ROOT);
  const tempDir = mkdtempSync(join(tmpdir(), "kithwire-pack-verify-"));
  try {
    const tarballs = [];
    for (const entry of PUBLISHABLE_PACKAGES) {
      const tgzPath = packPackage(entry.dir, tempDir);
      const { fileCount } = inspectTarball(tgzPath, entry.name, version);
      tarballs.push({ ...entry, tgzPath, fileCount });
      console.log(`✔ ${entry.name}@${version} (${fileCount} files verified)`);
    }
    await runConsumerSmokeTests(tarballs, tempDir);
    console.log(
      "✔ Clean-room ESM, CJS, and TypeScript (bundler + nodenext) consumer smoke tests passed.",
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  if (err && typeof err === "object" && "stdout" in err && err.stdout) {
    console.error(String(err.stdout));
  }
  if (err && typeof err === "object" && "stderr" in err && err.stderr) {
    console.error(String(err.stderr));
  }
  process.exit(1);
});
