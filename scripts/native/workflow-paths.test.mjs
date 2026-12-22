import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const workflow = readFileSync(
  new URL("../../.github/workflows/native.yml", import.meta.url),
  "utf8",
);
const trackedFiles = execFileSync("git", ["ls-files", "-z"], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter(Boolean);

function nativePathFilters() {
  const list = workflow.match(
    /^ {4}paths: &native-inputs\n((?: {6}(?:- '.+'|#.*)\n)+)/m,
  );
  assert.ok(list, "native.yml must declare its paths as &native-inputs");
  return [...list[1].matchAll(/^ {6}- '(.+)'$/gm)].map((entry) => entry[1]);
}

test("every native workflow path filter matches a tracked file", () => {
  const unmatched = nativePathFilters().filter(
    (pattern) => !trackedFiles.some((file) => matchesGlob(file, pattern)),
  );
  assert.deepEqual(unmatched, []);
});

test("pushes and pull requests trigger the native workflow on the same paths", () => {
  assert.equal(workflow.match(/^ {4}paths: /gm)?.length, 2);
  assert.match(workflow, /^ {2}pull_request:\n {4}paths: \*native-inputs$/m);
});

test("changes to the seed script and the session backend trigger the native workflow", () => {
  const filters = nativePathFilters();
  for (const file of [
    "examples/scripts/src/dev-seed.ts",
    "examples/scripts/src/token-backend.ts",
    "examples/shared/src/node.ts",
  ]) {
    assert.ok(trackedFiles.includes(file), `${file} is tracked`);
    assert.ok(
      filters.some((pattern) => matchesGlob(file, pattern)),
      `${file} triggers the native workflow`,
    );
  }
});
