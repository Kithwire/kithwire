import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const begin = "# BEGIN GENERATED RUSTFS CONTAINER PINS";
const end = "# END GENERATED RUSTFS CONTAINER PINS";

function containerImages(versions, nodeVersion) {
  if (!/^24\.\d+\.\d+$/.test(nodeVersion))
    throw new Error(".nvmrc must pin an exact Node 24 version");
  if (!/^\d+\.\d+\.\d+$/.test(versions.RUSTFS_VERSION))
    throw new Error("RUSTFS_VERSION must pin an exact RustFS version");
  for (const key of ["RUSTFS_IMAGE_DIGEST", "NODE_IMAGE_DIGEST"]) {
    if (!/^sha256:[a-f0-9]{64}$/.test(versions[key]))
      throw new Error(`${key} must pin a container manifest digest`);
  }
  return [
    {
      argument: "RUSTFS_NODE_IMAGE",
      repository: "library/node",
      tag: `${nodeVersion}-alpine`,
      digest: versions.NODE_IMAGE_DIGEST,
    },
    {
      argument: "RUSTFS_IMAGE",
      repository: "rustfs/rustfs",
      tag: versions.RUSTFS_VERSION,
      digest: versions.RUSTFS_IMAGE_DIGEST,
    },
  ];
}

export function containerPinBlock(versions, nodeVersion) {
  return [
    begin,
    "# Regenerate with node scripts/rustfs-container-pins.mjs --write.",
    ...containerImages(versions, nodeVersion).map(
      ({ argument, repository, tag, digest }) =>
        `ARG ${argument}=${repository.replace(/^library\//, "")}:${tag}@${digest}`,
    ),
    end,
  ].join("\n");
}

async function registryResponse(fetchRequest, url, options, phase) {
  let response;
  try {
    response = await fetchRequest(url, {
      ...options,
      redirect: "error",
    });
  } catch (error) {
    const kind = ["AbortError", "TimeoutError", "TypeError"].includes(
      error?.name,
    )
      ? error.name
      : "network error";
    throw new Error(`${phase} request failed (${kind})`);
  }
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      // Preserve the HTTP failure even if cancelling its response body fails.
    }
    throw new Error(`${phase} returned HTTP ${response.status}`);
  }
  return response;
}

async function registryDigest(image, fetchRequest, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  const auth = new URL("https://auth.docker.io/token");
  auth.searchParams.set("service", "registry.docker.io");
  auth.searchParams.set("scope", `repository:${image.repository}:pull`);
  const response = await registryResponse(
    fetchRequest,
    auth.href,
    { signal },
    "Docker Hub token service",
  );
  let authorization;
  try {
    authorization = await response.json();
  } catch {
    if (signal.aborted) throw new Error("Docker Hub token response timed out");
    throw new Error("Docker Hub token service returned malformed JSON");
  }
  const token = authorization?.token ?? authorization?.access_token;
  if (
    typeof token !== "string" ||
    token.length > 8_192 ||
    !/^[A-Za-z0-9._~+/-]+=*$/.test(token)
  )
    throw new Error("Docker Hub token service returned no valid pull token");
  const manifest = await registryResponse(
    fetchRequest,
    `https://registry-1.docker.io/v2/${image.repository}/manifests/${image.tag}`,
    {
      method: "HEAD",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept:
          "application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json",
      },
    },
    "Docker Hub manifest lookup",
  );
  const digest = manifest.headers.get("Docker-Content-Digest");
  if (!/^sha256:[a-f0-9]{64}$/.test(digest))
    throw new Error(
      "Docker Hub manifest returned a missing or malformed digest",
    );
  return digest;
}

export async function verifyRegistryContainerPins(
  versions,
  nodeVersion,
  { fetchRequest = fetch, timeoutMs = 20_000 } = {},
) {
  await Promise.all(
    containerImages(versions, nodeVersion).map(async (image) => {
      const name = `${image.repository}:${image.tag}`;
      try {
        const actual = await registryDigest(image, fetchRequest, timeoutMs);
        if (actual !== image.digest)
          throw new Error(
            `pinned digest ${image.digest} does not match tag digest ${actual}`,
          );
      } catch (error) {
        throw new Error(
          `Registry verification failed for ${name}: ${error.name} ${error.message}`,
        );
      }
    }),
  );
}

export function replaceContainerPins(dockerfile, versions, nodeVersion) {
  const start = dockerfile.indexOf(begin);
  const finish = dockerfile.indexOf(end);
  if (start !== 0 || finish < start)
    throw new Error("Missing RustFS container pin block before the first FROM");
  return (
    containerPinBlock(versions, nodeVersion) +
    dockerfile.slice(finish + end.length)
  );
}

export function verifyContainerPins(dockerfile, versions, nodeVersion) {
  if (replaceContainerPins(dockerfile, versions, nodeVersion) !== dockerfile)
    throw new Error(
      "RustFS Dockerfile pins are stale; run node scripts/rustfs-container-pins.mjs --write",
    );
  for (const [stage, image] of [
    ["initializer-build", "RUSTFS_NODE_IMAGE"],
    ["initializer", "RUSTFS_NODE_IMAGE"],
    ["server", "RUSTFS_IMAGE"],
  ]) {
    if (
      !new RegExp(`^FROM \\$\\{${image}\\} AS ${stage}$`, "m").test(dockerfile)
    )
      throw new Error(`RustFS ${stage} must use the generated ${image} pin`);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [mode, ...extra] = process.argv.slice(2);
    if (
      !["--check", "--write"].includes(mode) ||
      extra.length > 1 ||
      extra.some((option) => option !== "--verify-registry")
    )
      throw new Error(
        "Usage: rustfs-container-pins.mjs --check|--write [--verify-registry]",
      );
    const versions = parseEnv(
      readFileSync(new URL("./rustfs-versions.env", import.meta.url), "utf8"),
    );
    const nodeVersion = readFileSync(
      new URL("../.nvmrc", import.meta.url),
      "utf8",
    ).trim();
    const file = new URL("./Rustfs.Dockerfile", import.meta.url);
    const dockerfile = readFileSync(file, "utf8");
    if (mode === "--write") {
      const generated = replaceContainerPins(dockerfile, versions, nodeVersion);
      verifyContainerPins(generated, versions, nodeVersion);
      await verifyRegistryContainerPins(versions, nodeVersion);
      writeFileSync(file, generated);
    } else {
      verifyContainerPins(dockerfile, versions, nodeVersion);
      if (extra.includes("--verify-registry"))
        await verifyRegistryContainerPins(versions, nodeVersion);
    }
    console.log(
      mode === "--write" || extra.includes("--verify-registry")
        ? "RustFS container pins match the canonical versions and official registry tags."
        : "RustFS container defaults match the canonical inputs (offline check).",
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
