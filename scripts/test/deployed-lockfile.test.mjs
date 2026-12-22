import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { verifyDeployedPackages } from "../deployed-lockfile.mjs";

const lockfile = (packages) =>
  [
    "lockfileVersion: '9.0'",
    "",
    "packages:",
    "",
    ...Object.entries(packages).flatMap(([name, resolution]) => [
      `  '${name}':`,
      `    resolution: ${resolution}`,
      "    engines: {node: '>=18.0.0'}",
      "",
    ]),
    "snapshots:",
    "",
  ].join("\n");

const workspace = lockfile({
  "@effect/platform-node-shared@4.0.0": "{integrity: sha512-shared400}",
  "effect@4.0.0": "{integrity: sha512-effect400}",
  "vitest@5.0.2": "{integrity: sha512-vitest502}",
});

test("a deployment of locked packages and injected workspace packages passes", () => {
  const deployed = lockfile({
    "@effect/platform-node-shared@4.0.0": "{integrity: sha512-shared400}",
    "@kithwire/chat-core@file:packages/core":
      "{directory: packages/core, type: directory}",
    "effect@4.0.0": "{integrity: sha512-effect400}",
  });
  assert.equal(verifyDeployedPackages(workspace, deployed), 3);
});

test("a package resolved outside the lockfile fails and is named", () => {
  const deployed = lockfile({
    "@effect/platform-node-shared@4.2.0": "{integrity: sha512-shared420}",
    "effect@4.0.0": "{integrity: sha512-effect400}",
  });
  assert.throws(
    () => verifyDeployedPackages(workspace, deployed),
    /1 deployed package\(s\).*@effect\/platform-node-shared@4\.2\.0$/,
  );
});

test("a locked version with different contents fails", () => {
  const deployed = lockfile({
    "effect@4.0.0": "{integrity: sha512-somethingelse}",
  });
  assert.throws(
    () => verifyDeployedPackages(workspace, deployed),
    /effect@4\.0\.0/,
  );
});

test("an unreadable or empty lockfile fails instead of passing", () => {
  assert.throws(
    () => verifyDeployedPackages(workspace, lockfile({})),
    /lists no packages/,
  );
  assert.throws(
    () => verifyDeployedPackages(workspace, "lockfileVersion: '9.0'\n"),
    /no packages section/,
  );
  assert.throws(
    () =>
      verifyDeployedPackages(workspace.replace("'9.0'", "'10.0'"), workspace),
    /version 9\.0/,
  );
});

test("the checked-in lockfile is in the format the check reads", () => {
  const checkedIn = readFileSync(
    new URL("../../pnpm-lock.yaml", import.meta.url),
    "utf8",
  );
  assert.ok(verifyDeployedPackages(checkedIn, checkedIn) > 100);
});
