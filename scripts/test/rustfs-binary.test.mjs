import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseEnv } from "node:util";
import {
  expectedArchiveSha256,
  parseVersionOutput,
  pinnedBinaryMetadata,
  readExecutableTarget,
  releaseArchiveName,
  verifyBinaryManifest,
  verifyReleaseArchive,
} from "../rustfs-binary.mjs";

const versions = parseEnv(
  readFileSync(new URL("../rustfs-versions.env", import.meta.url), "utf8"),
);

function elfFixture(machine) {
  const header = Buffer.alloc(64);
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
  header.writeUInt16LE(machine, 18);
  return header;
}

function machoArm64Fixture() {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(0x0100000c, 4);
  return header;
}

test("release archives map to pinned platform names and verified SHA256 digests", () => {
  assert.equal(
    releaseArchiveName(versions.RUSTFS_VERSION, "linux", "amd64"),
    `rustfs-linux-x86_64-gnu-v${versions.RUSTFS_VERSION}.zip`,
  );
  assert.equal(
    releaseArchiveName(versions.RUSTFS_VERSION, "linux", "arm64"),
    `rustfs-linux-aarch64-gnu-v${versions.RUSTFS_VERSION}.zip`,
  );
  assert.equal(
    releaseArchiveName(versions.RUSTFS_VERSION, "darwin", "arm64"),
    `rustfs-macos-aarch64-v${versions.RUSTFS_VERSION}.zip`,
  );
  assert.throws(
    () => releaseArchiveName(versions.RUSTFS_VERSION, "win32", "amd64"),
    /Unsupported RustFS release target/,
  );
  const archive = Buffer.from("fixture-rustfs-archive");
  const digest = createHash("sha256").update(archive).digest("hex");
  const custom = { ...versions, RUSTFS_SHA256_LINUX_AMD64: digest };
  assert.equal(verifyReleaseArchive(archive, custom, "linux", "amd64"), digest);
  assert.throws(
    () =>
      verifyReleaseArchive(Buffer.from("tampered"), custom, "linux", "amd64"),
    /checksum mismatch/,
  );
  assert.throws(
    () =>
      expectedArchiveSha256(
        { ...versions, RUSTFS_SHA256_LINUX_AMD64: "bad" },
        "linux",
        "amd64",
      ),
    /RUSTFS_SHA256_LINUX_AMD64/,
  );
});

test("cached binaries must match the pinned version, archive digest, platform, arch and checksum", () => {
  const binary = elfFixture(0xb7);
  const versionOutput = `rustfs ${versions.RUSTFS_VERSION}\nbuild os     : linux-aarch64\n`;
  const manifest = pinnedBinaryMetadata(binary, versions, "linux", "arm64", {
    versionOutput,
  });
  assert.deepEqual(
    verifyBinaryManifest(binary, manifest, versions, "linux", "arm64", {
      versionOutput,
    }),
    manifest,
  );
  assert.throws(
    () =>
      verifyBinaryManifest(
        Buffer.concat([binary, Buffer.from("changed")]),
        manifest,
        versions,
        "linux",
        "arm64",
      ),
    /checksum/,
  );
  assert.throws(
    () =>
      verifyBinaryManifest(
        binary,
        { ...manifest, rustfsVersion: "0.0.0" },
        versions,
        "linux",
        "arm64",
      ),
    /manifest/,
  );
  assert.throws(
    () => pinnedBinaryMetadata(binary, versions, "darwin", "arm64"),
    /platform/,
  );
  assert.throws(
    () => pinnedBinaryMetadata(binary, versions, "linux", "amd64"),
    /architecture/,
  );
});

test("wrong version, target or malformed executables are rejected before execution", () => {
  assert.deepEqual(readExecutableTarget(elfFixture(0x3e)), {
    platform: "linux",
    arch: "amd64",
  });
  assert.deepEqual(readExecutableTarget(machoArm64Fixture()), {
    platform: "darwin",
    arch: "arm64",
  });
  assert.throws(
    () =>
      pinnedBinaryMetadata(elfFixture(0x3e), versions, "linux", "amd64", {
        versionOutput: "rustfs 0.9.0\nbuild os     : linux-x86_64\n",
      }),
    /version does not match/,
  );
  assert.throws(
    () =>
      pinnedBinaryMetadata(elfFixture(0x3e), versions, "linux", "amd64", {
        versionOutput: `rustfs ${versions.RUSTFS_VERSION}\nbuild os     : linux-aarch64\n`,
      }),
    /platform or architecture/,
  );
  assert.throws(() => parseVersionOutput("not rustfs"), /version/);
  assert.throws(
    () => readExecutableTarget(Buffer.from("unrelated executable")),
    /Missing or unsupported executable header/,
  );
  assert.throws(
    () => readExecutableTarget(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
    /Missing or unsupported executable header/,
  );
});
