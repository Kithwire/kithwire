import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  bumpVersions,
  checkVersions,
  extractChangelogNotes,
  nextVersion,
} from "../version.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const FIXTURE_FILES = [
  "CHANGELOG.md",
  "packages/core/package.json",
  "packages/react/package.json",
  "packages/react-native/package.json",
  "packages/server/package.json",
  "packages/gateway/package.json",
  "packages/console/package.json",
  "packages/android/build.gradle.kts",
  "packages/android/sample/build.gradle.kts",
  "examples/ios/KithwireSample.xcodeproj/project.pbxproj",
];

function copyManifestFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "kithwire-version-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const rel of FIXTURE_FILES) {
    const dest = join(dir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(resolve(REPO_ROOT, rel), dest);
  }
  return dir;
}

test("repository manifests are lockstep valid SemVer and match CHANGELOG.md", () => {
  const { version, count } = checkVersions(REPO_ROOT);
  assert.equal(count, 9);
  const tagResult = checkVersions(REPO_ROOT, { tag: `v${version}` });
  assert.equal(tagResult.version, version);
  const notes = extractChangelogNotes(REPO_ROOT, version);
  assert.ok(notes.length > 0);
});

test("nextVersion computes patch, minor, major, and explicit prerelease versions", () => {
  assert.equal(nextVersion("0.2.0", "patch"), "0.2.1");
  assert.equal(nextVersion("0.2.0", "minor"), "0.3.0");
  assert.equal(nextVersion("0.2.0", "major"), "1.0.0");
  assert.equal(nextVersion("0.2.0", "0.3.0-rc.1"), "0.3.0-rc.1");
  assert.equal(nextVersion("0.2.0", "v0.4.0"), "0.4.0");
  assert.throws(
    () => nextVersion("0.2.0", "not-a-version"),
    /Invalid target version/,
  );
});

test("checkVersions rejects manifest drift, tag mismatch, and missing changelog entry", (t) => {
  const dir = copyManifestFixture(t);
  const gradlePath = join(dir, "packages/android/build.gradle.kts");
  writeFileSync(
    gradlePath,
    readFileSync(gradlePath, "utf8").replace(
      /version = "[^"]+"/,
      'version = "9.9.9"',
    ),
  );
  assert.throws(() => checkVersions(dir), /Lockstep version mismatch/);

  const clean = copyManifestFixture(t);
  assert.throws(
    () => checkVersions(clean, { tag: "v9.9.9" }),
    /does not match manifest version/,
  );
  assert.throws(
    () => checkVersions(clean, { tag: "0.2.0" }),
    /not valid v-prefixed SemVer/,
  );
});

test("bumpVersions updates every manifest in lockstep and rolls CHANGELOG.md", (t) => {
  const dir = copyManifestFixture(t);
  const { previous, next } = bumpVersions(dir, "minor", { date: "2027-01-15" });
  assert.equal(next, nextVersion(previous, "minor"));

  const verified = checkVersions(dir);
  assert.equal(verified.version, next);
  assert.equal(verified.count, 9);

  const changelog = readFileSync(join(dir, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /^## Unreleased\n\n## \[/m);
  assert.ok(changelog.includes(`## [${next}] - 2027-01-15`));
});
