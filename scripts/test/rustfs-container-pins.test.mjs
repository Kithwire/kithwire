import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseEnv } from "node:util";
import {
  containerPinBlock,
  replaceContainerPins,
  verifyContainerPins,
} from "../rustfs-container-pins.mjs";

const versions = parseEnv(
  readFileSync(new URL("../rustfs-versions.env", import.meta.url), "utf8"),
);
const nodeVersion = readFileSync(
  new URL("../../.nvmrc", import.meta.url),
  "utf8",
).trim();
const dockerfile = readFileSync(
  new URL("../Rustfs.Dockerfile", import.meta.url),
  "utf8",
);

test("checked-in defaults support direct Compose with canonical image pins", () => {
  verifyContainerPins(dockerfile, versions, nodeVersion);
});

test("version or digest drift fails until generation preserves the build body", () => {
  for (const changed of [
    { ...versions, RUSTFS_VERSION: "1.2.0" },
    { ...versions, NODE_IMAGE_DIGEST: `sha256:${"a".repeat(64)}` },
  ]) {
    assert.throws(() => verifyContainerPins(dockerfile, changed, nodeVersion));
    const generated = replaceContainerPins(dockerfile, changed, nodeVersion);
    verifyContainerPins(generated, changed, nodeVersion);
    assert.equal(
      generated.slice(generated.indexOf("\n\nFROM")),
      dockerfile.slice(dockerfile.indexOf("\n\nFROM")),
    );
  }
  assert.throws(() => verifyContainerPins(dockerfile, versions, "24.22.0"));
});

test("floating versions and malformed digests cannot generate defaults", () => {
  assert.throws(() => containerPinBlock(versions, "24"));
  assert.throws(() =>
    containerPinBlock({ ...versions, RUSTFS_VERSION: "latest" }, nodeVersion),
  );
  assert.throws(() =>
    containerPinBlock(
      { ...versions, RUSTFS_IMAGE_DIGEST: "sha256:bad" },
      nodeVersion,
    ),
  );
  assert.throws(() =>
    replaceContainerPins("FROM node:24-alpine\n", versions, nodeVersion),
  );
});

test("a stage cannot bypass the generated pin with a floating image", () => {
  const floating = dockerfile.replace(
    "FROM ${RUSTFS_IMAGE} AS server",
    "FROM rustfs/rustfs:latest AS server",
  );
  assert.throws(() => verifyContainerPins(floating, versions, nodeVersion));
});
