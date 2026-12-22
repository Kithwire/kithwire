#!/usr/bin/env node
// Lockstep Semantic Versioning manager for Kithwire.
// Usage:
//   node scripts/version.mjs check [--tag vX.Y.Z]
//   node scripts/version.mjs bump <patch|minor|major|X.Y.Z> [--date YYYY-MM-DD] [--no-changelog]
//   node scripts/version.mjs notes <X.Y.Z|vX.Y.Z>
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const JSON_MANIFESTS = [
  "packages/core/package.json",
  "packages/react/package.json",
  "packages/react-native/package.json",
  "packages/server/package.json",
  "packages/gateway/package.json",
  "packages/console/package.json",
];

const PATTERN_MANIFESTS = [
  {
    path: "packages/android/build.gradle.kts",
    pattern: /(allprojects\s*\{[^}]*\bversion\s*=\s*")([^"]+)(")/,
    expectedMatches: 1,
  },
  {
    path: "packages/android/sample/build.gradle.kts",
    pattern: /(\bversionName\s*=\s*")([^"]+)(")/,
    expectedMatches: 1,
  },
  {
    path: "examples/ios/KithwireSample.xcodeproj/project.pbxproj",
    pattern: /(\bMARKETING_VERSION\s*=\s*)([^;]+)(;)/g,
    expectedMatches: 2,
  },
];

export function parseSemver(version) {
  const match = SEMVER_RE.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
    build: match[5] ?? null,
  };
}

export function nextVersion(current, target) {
  const parsed = parseSemver(current);
  if (!parsed)
    throw new Error(`Current version is not valid SemVer: ${current}`);
  if (target === "major") return `${parsed.major + 1}.0.0`;
  if (target === "minor") return `${parsed.major}.${parsed.minor + 1}.0`;
  if (target === "patch")
    return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  const cleaned = target.startsWith("v") ? target.slice(1) : target;
  if (!parseSemver(cleaned)) {
    throw new Error(
      `Invalid target version "${target}". Use patch, minor, major, or a SemVer string (e.g. 0.3.0 or 0.3.0-rc.1).`,
    );
  }
  return cleaned;
}

export function readVersions(rootDir) {
  const found = [];
  for (const rel of JSON_MANIFESTS) {
    const abs = resolve(rootDir, rel);
    const data = JSON.parse(readFileSync(abs, "utf8"));
    found.push({ path: rel, version: data.version });
  }
  for (const entry of PATTERN_MANIFESTS) {
    const abs = resolve(rootDir, entry.path);
    const text = readFileSync(abs, "utf8");
    const flags = entry.pattern.flags.includes("g")
      ? entry.pattern.flags
      : `${entry.pattern.flags}g`;
    const re = new RegExp(entry.pattern.source, flags);
    const matches = [...text.matchAll(re)];
    if (matches.length !== entry.expectedMatches) {
      throw new Error(
        `${entry.path}: expected ${entry.expectedMatches} version match(es), found ${matches.length}`,
      );
    }
    const versions = new Set(matches.map((m) => m[2].trim()));
    if (versions.size !== 1) {
      throw new Error(
        `${entry.path}: inconsistent versions within file: ${[...versions].join(", ")}`,
      );
    }
    found.push({ path: entry.path, version: [...versions][0] });
  }
  return found;
}

export function extractChangelogNotes(rootDir, versionInput) {
  const version = versionInput.startsWith("v")
    ? versionInput.slice(1)
    : versionInput;
  const changelog = readFileSync(resolve(rootDir, "CHANGELOG.md"), "utf8");
  const lines = changelog.split(/\r?\n/);
  const headingPrefix = `## [${version}]`;
  const startIdx = lines.findIndex(
    (line) => line === headingPrefix || line.startsWith(`${headingPrefix} `),
  );
  if (startIdx === -1) {
    throw new Error(
      `CHANGELOG.md has no section for version ${version} (expected "${headingPrefix}")`,
    );
  }
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith("## ")) {
      endIdx = i;
      break;
    }
  }
  const body = lines
    .slice(startIdx + 1, endIdx)
    .join("\n")
    .trim();
  if (!body) {
    throw new Error(`CHANGELOG.md section "${headingPrefix}" is empty`);
  }
  return body;
}

export function checkVersions(rootDir, { tag } = {}) {
  const entries = readVersions(rootDir);
  for (const entry of entries) {
    if (typeof entry.version !== "string" || !parseSemver(entry.version)) {
      throw new Error(`${entry.path}: invalid SemVer "${entry.version}"`);
    }
  }
  const unique = new Set(entries.map((e) => e.version));
  if (unique.size !== 1) {
    const details = entries.map((e) => `  ${e.path}: ${e.version}`).join("\n");
    throw new Error(`Lockstep version mismatch across manifests:\n${details}`);
  }
  const version = entries[0].version;
  if (tag !== undefined) {
    if (!tag.startsWith("v") || !parseSemver(tag.slice(1))) {
      throw new Error(
        `Tag "${tag}" is not valid v-prefixed SemVer (expected vX.Y.Z)`,
      );
    }
    if (tag !== `v${version}`) {
      throw new Error(
        `Tag "${tag}" does not match manifest version "${version}" (expected v${version})`,
      );
    }
    extractChangelogNotes(rootDir, version);
  }
  return { version, count: entries.length };
}

export function bumpVersions(
  rootDir,
  target,
  { date = new Date().toISOString().slice(0, 10), updateChangelog = true } = {},
) {
  const { version: current } = checkVersions(rootDir);
  const next = nextVersion(current, target);
  if (next === current) {
    throw new Error(`Target version ${next} equals current version ${current}`);
  }

  for (const rel of JSON_MANIFESTS) {
    const abs = resolve(rootDir, rel);
    const raw = readFileSync(abs, "utf8");
    const updated = raw.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${next}$3`);
    if (updated === raw)
      throw new Error(`${rel}: failed to update version field`);
    writeFileSync(abs, updated);
  }

  for (const entry of PATTERN_MANIFESTS) {
    const abs = resolve(rootDir, entry.path);
    const raw = readFileSync(abs, "utf8");
    const flags = entry.pattern.flags.includes("g")
      ? entry.pattern.flags
      : `${entry.pattern.flags}g`;
    const re = new RegExp(entry.pattern.source, flags);
    let replacements = 0;
    const updated = raw.replace(re, (_m, pre, _ver, post) => {
      replacements += 1;
      return `${pre}${next}${post}`;
    });
    if (replacements !== entry.expectedMatches) {
      throw new Error(
        `${entry.path}: expected ${entry.expectedMatches} replacement(s), made ${replacements}`,
      );
    }
    writeFileSync(abs, updated);
  }

  if (updateChangelog) {
    const changelogPath = resolve(rootDir, "CHANGELOG.md");
    const changelog = readFileSync(changelogPath, "utf8");
    if (!changelog.includes("## Unreleased")) {
      throw new Error('CHANGELOG.md must contain a "## Unreleased" heading');
    }
    const updated = changelog.replace(
      "## Unreleased",
      `## Unreleased\n\n## [${next}] - ${date}`,
    );
    writeFileSync(changelogPath, updated);
  }

  return { previous: current, next };
}

function main() {
  const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (cmd === "check") {
    const tagIdx = args.indexOf("--tag");
    const tag = tagIdx !== -1 ? args[tagIdx + 1] : undefined;
    if (tagIdx !== -1 && !tag) {
      throw new Error("--tag requires a value (e.g. --tag v0.2.0)");
    }
    const { version, count } = checkVersions(rootDir, { tag });
    console.log(
      tag
        ? `Version ${version} verified across ${count} manifests and matches tag ${tag} + CHANGELOG.md.`
        : `Version ${version} is consistent across all ${count} manifests.`,
    );
    return;
  }

  if (cmd === "bump") {
    const target = args[1];
    if (!target) {
      throw new Error(
        "Usage: node scripts/version.mjs bump <patch|minor|major|X.Y.Z>",
      );
    }
    const dateIdx = args.indexOf("--date");
    const date = dateIdx !== -1 ? args[dateIdx + 1] : undefined;
    const updateChangelog = !args.includes("--no-changelog");
    const { previous, next } = bumpVersions(rootDir, target, {
      ...(date ? { date } : {}),
      updateChangelog,
    });
    console.log(`Bumped Kithwire from ${previous} to ${next}.`);
    console.log(`Next steps:`);
    console.log(`  1. Review git diff and CHANGELOG.md`);
    console.log(`  2. git commit -am "release: v${next}"`);
    console.log(`  3. git tag -a v${next} -m "Release v${next}"`);
    console.log(`  4. git push origin master --tags`);
    return;
  }

  if (cmd === "notes") {
    const version = args[1];
    if (!version) {
      throw new Error("Usage: node scripts/version.mjs notes <X.Y.Z|vX.Y.Z>");
    }
    process.stdout.write(`${extractChangelogNotes(rootDir, version)}\n`);
    return;
  }

  throw new Error(
    "Usage: node scripts/version.mjs <check [--tag vX.Y.Z] | bump <patch|minor|major|X.Y.Z> | notes <version>>",
  );
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
