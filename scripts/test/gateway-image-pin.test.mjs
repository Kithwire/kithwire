import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseEnv } from "node:util";
import {
  gatewayNodeImage,
  replaceGatewayImagePin,
  verifyGatewayImagePin,
} from "../gateway-image-pin.mjs";

const versions = parseEnv(
  readFileSync(new URL("../rustfs-versions.env", import.meta.url), "utf8"),
);
const nodeVersion = readFileSync(
  new URL("../../.nvmrc", import.meta.url),
  "utf8",
).trim();
const dockerfile = readFileSync(
  new URL("../../packages/gateway/Dockerfile", import.meta.url),
  "utf8",
);

test("the gateway image runs .nvmrc's Node at the recorded digest", () => {
  verifyGatewayImagePin(dockerfile, versions, nodeVersion);
  assert.match(
    dockerfile,
    new RegExp(
      `^ARG NODE_IMAGE=node:${nodeVersion.replaceAll(".", "\\.")}-alpine@sha256:[a-f0-9]{64}$`,
      "m",
    ),
  );
});

test("a different .nvmrc or digest fails until the pin is regenerated", () => {
  for (const [changedVersions, changedNode] of [
    [versions, "24.22.3"],
    [
      { ...versions, NODE_IMAGE_DIGEST: `sha256:${"a".repeat(64)}` },
      nodeVersion,
    ],
  ]) {
    assert.throws(
      () => verifyGatewayImagePin(dockerfile, changedVersions, changedNode),
      /stale/,
    );
    const generated = replaceGatewayImagePin(
      dockerfile,
      changedVersions,
      changedNode,
    );
    verifyGatewayImagePin(generated, changedVersions, changedNode);
    assert.equal(
      generated.slice(generated.indexOf("\nFROM")),
      dockerfile.slice(dockerfile.indexOf("\nFROM")),
    );
  }
});

test("no stage may float or pin another image", () => {
  for (const stage of ["build", "console", "runtime"]) {
    const floating = dockerfile.replace(
      `FROM \${NODE_IMAGE} AS ${stage}`,
      `FROM node:24-alpine AS ${stage}`,
    );
    assert.notEqual(floating, dockerfile);
    assert.throws(
      () => verifyGatewayImagePin(floating, versions, nodeVersion),
      /Every gateway image stage must start FROM/,
    );
  }
});

test("a floating Node version or malformed digest cannot be pinned", () => {
  assert.throws(() => gatewayNodeImage(versions, "24"));
  assert.throws(() => gatewayNodeImage(versions, "lts"));
  assert.throws(() =>
    gatewayNodeImage(
      { ...versions, NODE_IMAGE_DIGEST: "sha256:bad" },
      nodeVersion,
    ),
  );
  assert.throws(() =>
    replaceGatewayImagePin(
      "FROM node:24-alpine AS build\n",
      versions,
      nodeVersion,
    ),
  );
});
