import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { PRIVATE_PATHS } from "./private-paths.mjs";

const root = new URL("../../", import.meta.url);
const git = (...args) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8" });

test("git ignores a deployment's credentials and backups wherever they plausibly land", () => {
  const visible = PRIVATE_PATHS.filter(
    (path) => git("check-ignore", "--no-index", "-q", path).status !== 0,
  );
  assert.deepEqual(visible, []);
});

// The patterns are broad on purpose; a tracked file of the same shape must
// be named as an exception, or the next clone could not commit a change to it.
test("git ignores no tracked env file, dump or archive", () => {
  const tracked = git("ls-files").stdout.split("\n");
  const shaped = tracked.filter((path) =>
    /(^|\/)\.env(\.|$)|\.env$|\.dump$|\.gz$|\.tgz$|(^|\/)backups?\//.test(path),
  );
  assert.ok(shaped.includes("deploy/.env.example"));
  assert.ok(shaped.includes("scripts/rustfs-versions.env"));
  const ignored = shaped.filter(
    (path) => git("check-ignore", "--no-index", "-q", path).status === 0,
  );
  assert.deepEqual(ignored, []);
});
