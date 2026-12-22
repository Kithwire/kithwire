#!/usr/bin/env node
// Verifies Maven Central artifacts published to ~/.m2/repository/io/github/kithwire
// (POM metadata, license, SCM, coordinates, sources jar, javadoc jar, and inter-module deps).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkVersions } from "./version.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const M2_GROUP_DIR = join(
  homedir(),
  ".m2",
  "repository",
  "io",
  "github",
  "kithwire",
);

const ARTIFACTS = {
  "chat-core": { packaging: "jar", requiresDep: null },
  "chat-ui": { packaging: "aar", requiresDep: "chat-core" },
  "chat-ui-compose": { packaging: "aar", requiresDep: "chat-ui" },
};

const { version } = checkVersions(REPO_ROOT);
const requested = process.argv.slice(2);
const targets = requested.length > 0 ? requested : Object.keys(ARTIFACTS);

for (const artifact of targets) {
  const spec = ARTIFACTS[artifact];
  assert.ok(
    spec,
    `Unknown artifact "${artifact}". Expected: ${Object.keys(ARTIFACTS).join(", ")}`,
  );
  const dir = join(M2_GROUP_DIR, artifact, version);
  const expectedFiles = [
    `${artifact}-${version}.${spec.packaging}`,
    `${artifact}-${version}-sources.jar`,
    `${artifact}-${version}-javadoc.jar`,
    `${artifact}-${version}.pom`,
    `${artifact}-${version}.module`,
  ];
  for (const file of expectedFiles) {
    assert.ok(
      existsSync(join(dir, file)),
      `Missing Maven artifact: ${join(dir, file)}`,
    );
  }
  const pom = readFileSync(join(dir, `${artifact}-${version}.pom`), "utf8");
  assert.ok(
    pom.includes("<groupId>io.github.kithwire</groupId>"),
    `${artifact}: wrong groupId`,
  );
  assert.ok(
    pom.includes(`<artifactId>${artifact}</artifactId>`),
    `${artifact}: wrong artifactId`,
  );
  assert.ok(
    pom.includes(`<version>${version}</version>`),
    `${artifact}: wrong version`,
  );
  assert.ok(
    pom.includes("Apache License, Version 2.0"),
    `${artifact}: missing Apache-2.0 license`,
  );
  assert.ok(
    pom.includes("https://github.com/Kithwire/kithwire"),
    `${artifact}: missing SCM/URL`,
  );
  assert.ok(
    !pom.includes("unspecified"),
    `${artifact}: POM contains "unspecified" version`,
  );
  if (spec.requiresDep) {
    assert.ok(
      pom.includes(`<artifactId>${spec.requiresDep}</artifactId>`),
      `${artifact}: missing dependency on ${spec.requiresDep}`,
    );
  }
  console.log(
    `✔ io.github.kithwire:${artifact}:${version} (${spec.packaging} + sources + javadoc + POM)`,
  );
}
