import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const RELEASE_TARGETS = {
  "linux/amd64": {
    archive: (version) => `rustfs-linux-x86_64-gnu-v${version}.zip`,
    checksumKey: "RUSTFS_SHA256_LINUX_AMD64",
  },
  "linux/arm64": {
    archive: (version) => `rustfs-linux-aarch64-gnu-v${version}.zip`,
    checksumKey: "RUSTFS_SHA256_LINUX_ARM64",
  },
  "darwin/arm64": {
    archive: (version) => `rustfs-macos-aarch64-v${version}.zip`,
    checksumKey: "RUSTFS_SHA256_DARWIN_ARM64",
  },
};

const BUILD_OS_TARGETS = {
  "linux-x86_64": { platform: "linux", arch: "amd64" },
  "linux-aarch64": { platform: "linux", arch: "arm64" },
  "macos-aarch64": { platform: "darwin", arch: "arm64" },
  "macos-x86_64": { platform: "darwin", arch: "amd64" },
};

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");

function releaseTarget(platform, arch) {
  const target = RELEASE_TARGETS[`${platform}/${arch}`];
  if (!target)
    throw new Error(`Unsupported RustFS release target ${platform}/${arch}`);
  return target;
}

export function releaseArchiveName(version, platform, arch) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? ""))
    throw new Error("RUSTFS_VERSION must pin an exact RustFS version");
  return releaseTarget(platform, arch).archive(version);
}

export function expectedArchiveSha256(versions, platform, arch) {
  const { checksumKey } = releaseTarget(platform, arch);
  const expected = versions[checksumKey];
  if (!/^[a-f0-9]{64}$/.test(expected ?? ""))
    throw new Error(`${checksumKey} must pin a lowercase SHA256 digest`);
  return expected;
}

export function verifyReleaseArchive(archive, versions, platform, arch) {
  const expected = expectedArchiveSha256(versions, platform, arch);
  const actual = sha256Hex(archive);
  if (actual !== expected)
    throw new Error(
      `Downloaded RustFS archive checksum mismatch for ${platform}/${arch}`,
    );
  return actual;
}

export function readExecutableTarget(binary) {
  if (
    binary.length >= 20 &&
    binary.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
  ) {
    if (binary[4] !== 2 || binary[5] !== 1)
      throw new Error("Unsupported ELF RustFS executable format");
    const machine = binary.readUInt16LE(18);
    if (machine === 0x3e) return { platform: "linux", arch: "amd64" };
    if (machine === 0xb7) return { platform: "linux", arch: "arm64" };
    throw new Error("Unsupported ELF RustFS architecture");
  }
  if (binary.length >= 8 && binary.readUInt32LE(0) === 0xfeedfacf) {
    const cpu = binary.readUInt32LE(4);
    if (cpu === 0x0100000c) return { platform: "darwin", arch: "arm64" };
    if (cpu === 0x01000007) return { platform: "darwin", arch: "amd64" };
    throw new Error("Unsupported Mach-O RustFS architecture");
  }
  throw new Error("Missing or unsupported executable header");
}

export function parseVersionOutput(output) {
  const version = /^rustfs\s+(\d+\.\d+\.\d+)\b/m.exec(output)?.[1];
  if (!version)
    throw new Error("RustFS --version output did not report a version");
  const buildOs = /^build os\s*:\s*([a-z0-9_-]+)$/m.exec(output)?.[1];
  const target = buildOs ? BUILD_OS_TARGETS[buildOs] : undefined;
  return { version, target };
}

export function pinnedBinaryMetadata(
  binary,
  versions,
  platform,
  arch,
  { versionOutput } = {},
) {
  if (!/^\d+\.\d+\.\d+$/.test(versions.RUSTFS_VERSION ?? ""))
    throw new Error("RUSTFS_VERSION must pin an exact RustFS version");
  const archiveSha256 = expectedArchiveSha256(versions, platform, arch);
  const detected = readExecutableTarget(binary);
  if (detected.platform !== platform || detected.arch !== arch)
    throw new Error("Cached RustFS platform or architecture does not match");
  if (versionOutput !== undefined) {
    const reported = parseVersionOutput(versionOutput);
    if (reported.version !== versions.RUSTFS_VERSION)
      throw new Error("RustFS binary version does not match the version pin");
    if (
      reported.target &&
      (reported.target.platform !== platform || reported.target.arch !== arch)
    )
      throw new Error("RustFS binary platform or architecture does not match");
  }
  return {
    rustfsVersion: versions.RUSTFS_VERSION,
    archiveSha256,
    platform,
    arch,
    sha256: sha256Hex(binary),
  };
}

export function verifyBinaryManifest(
  binary,
  manifest,
  versions,
  platform,
  arch,
  options,
) {
  const actual = pinnedBinaryMetadata(
    binary,
    versions,
    platform,
    arch,
    options,
  );
  if (Object.keys(actual).some((key) => manifest[key] !== actual[key]))
    throw new Error("Cached RustFS manifest or checksum does not match");
  return actual;
}

function parseCliArgs(argv) {
  const [mode, ...rest] = argv;
  const optionValue = (flag, fallback) => {
    const index = rest.indexOf(flag);
    return index >= 0 ? rest[index + 1] : fallback;
  };
  const hostArch = { x64: "amd64", arm64: "arm64" }[process.arch];
  const platform = optionValue("--platform", process.platform);
  const arch = optionValue("--arch", hostArch);
  const targetPath = rest[0]?.startsWith("--") ? undefined : rest[0];
  return { mode, targetPath, platform, arch, hostArch };
}

function runCli(argv) {
  const { mode, targetPath, platform, arch, hostArch } = parseCliArgs(argv);
  const versions = parseEnv(
    readFileSync(new URL("./rustfs-versions.env", import.meta.url), "utf8"),
  );
  if (mode === "--archive-name") {
    console.log(releaseArchiveName(versions.RUSTFS_VERSION, platform, arch));
    return;
  }
  if (
    !["--verify-archive", "--record", "--check"].includes(mode) ||
    !targetPath
  )
    throw new Error(
      "Usage: rustfs-binary.mjs --archive-name|--verify-archive ARCHIVE|--record BINARY|--check BINARY [--platform OS] [--arch ARCH]",
    );
  const data = readFileSync(targetPath);
  if (mode === "--verify-archive") {
    verifyReleaseArchive(data, versions, platform, arch);
    console.log(`Verified RustFS release archive (${platform}/${arch}).`);
    return;
  }
  const canExecute = platform === process.platform && arch === hostArch;
  if (mode === "--record") {
    readExecutableTarget(data);
    const versionOutput = canExecute
      ? execFileSync(targetPath, ["--version"], {
          encoding: "utf8",
          timeout: 5_000,
        })
      : undefined;
    const manifest = pinnedBinaryMetadata(data, versions, platform, arch, {
      versionOutput,
    });
    writeFileSync(`${targetPath}.json`, `${JSON.stringify(manifest)}\n`, {
      mode: 0o644,
    });
  } else {
    const manifest = JSON.parse(readFileSync(`${targetPath}.json`, "utf8"));
    verifyBinaryManifest(data, manifest, versions, platform, arch);
    if (canExecute) {
      const versionOutput = execFileSync(targetPath, ["--version"], {
        encoding: "utf8",
        timeout: 5_000,
      });
      pinnedBinaryMetadata(data, versions, platform, arch, { versionOutput });
    }
  }
  console.log(`Verified pinned RustFS binary (${platform}/${arch}).`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    console.error(`RustFS binary verification failed: ${error.message}`);
    process.exitCode = 1;
  }
}
