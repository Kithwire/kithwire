// What .dockerignore keeps out of an image build, asked of the container
// runtime itself: a scratch directory with the repository's .dockerignore, a
// file at every path a deployment's credentials or backups could plausibly
// land at (scripts/test/private-paths.mjs) and the build inputs of the same
// shape, sent as a build context and exported. Both stages of the gateway
// image `COPY . .`, so whatever survives here would be in a build layer.
// Run by scripts/test/rustfs-network.sh:
//   node scripts/test/build-context.mjs <docker|podman>
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BUILD_INPUTS, PRIVATE_PATHS } from "./private-paths.mjs";

const runtime = process.argv[2] ?? "docker";
const directory = mkdtempSync(join(tmpdir(), "kithwire-build-context-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
const context = join(directory, "context");
const exported = join(directory, "exported");

const KEPT = [...BUILD_INPUTS, "packages/gateway/src/index.ts"];
for (const path of [...PRIVATE_PATHS, ...KEPT]) {
  mkdirSync(dirname(join(context, path)), { recursive: true });
  writeFileSync(join(context, path), "fixture\n");
}
copyFileSync(".dockerignore", join(context, ".dockerignore"));
writeFileSync(join(directory, "Dockerfile"), "FROM scratch\nCOPY . /\n");

const build = spawnSync(
  runtime,
  [
    "build",
    "--quiet",
    "--file",
    join(directory, "Dockerfile"),
    "--output",
    `type=local,dest=${exported}`,
    context,
  ],
  { encoding: "utf8" },
);
assert.equal(build.status, 0, build.stderr);

assert.deepEqual(
  PRIVATE_PATHS.filter((path) => existsSync(join(exported, path))),
  [],
  "a build context holds a deployment's credentials or backups",
);
assert.deepEqual(
  KEPT.filter((path) => !existsSync(join(exported, path))),
  [],
  "a build input is missing from the build context",
);
console.log(
  `An image build context holds none of ${PRIVATE_PATHS.length} credential and backup paths, and keeps its build inputs.`,
);
