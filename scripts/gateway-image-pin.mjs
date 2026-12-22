// The gateway image runs the Node the tests ran: its one base image is
// `.nvmrc`'s exact version at the manifest digest scripts/rustfs-versions.env
// records (the same Node image the RustFS initializer is pinned to, whose
// digest `rustfs-container-pins.mjs --write` verifies against Docker Hub).
// --check fails on drift; --write regenerates the ARG default.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const ARGUMENT = "NODE_IMAGE";
const pinLine = /^ARG NODE_IMAGE=.*$/m;

export function gatewayNodeImage(versions, nodeVersion) {
  if (!/^24\.\d+\.\d+$/.test(nodeVersion))
    throw new Error(".nvmrc must pin an exact Node 24 version");
  if (!/^sha256:[a-f0-9]{64}$/.test(versions.NODE_IMAGE_DIGEST ?? ""))
    throw new Error("NODE_IMAGE_DIGEST must pin a container manifest digest");
  return `node:${nodeVersion}-alpine@${versions.NODE_IMAGE_DIGEST}`;
}

export function replaceGatewayImagePin(dockerfile, versions, nodeVersion) {
  if (!pinLine.test(dockerfile))
    throw new Error(`The gateway Dockerfile declares no ${ARGUMENT} argument`);
  return dockerfile.replace(
    pinLine,
    `ARG ${ARGUMENT}=${gatewayNodeImage(versions, nodeVersion)}`,
  );
}

export function verifyGatewayImagePin(dockerfile, versions, nodeVersion) {
  if (replaceGatewayImagePin(dockerfile, versions, nodeVersion) !== dockerfile)
    throw new Error(
      "The gateway Dockerfile's Node image is stale; run node scripts/gateway-image-pin.mjs --write",
    );
  const stages = dockerfile.match(/^FROM .*$/gm) ?? [];
  const floating = stages.filter(
    (stage) => !stage.startsWith(`FROM \${${ARGUMENT}} AS `),
  );
  if (stages.length === 0 || floating.length > 0)
    throw new Error(
      `Every gateway image stage must start FROM \${${ARGUMENT}}: ${floating.join("; ") || "no stage found"}`,
    );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [mode, ...extra] = process.argv.slice(2);
    if (!["--check", "--write"].includes(mode) || extra.length > 0)
      throw new Error("Usage: gateway-image-pin.mjs --check|--write");
    const versions = parseEnv(
      readFileSync(new URL("./rustfs-versions.env", import.meta.url), "utf8"),
    );
    const nodeVersion = readFileSync(
      new URL("../.nvmrc", import.meta.url),
      "utf8",
    ).trim();
    const file = new URL("../packages/gateway/Dockerfile", import.meta.url);
    const dockerfile = readFileSync(file, "utf8");
    if (mode === "--write") {
      const generated = replaceGatewayImagePin(
        dockerfile,
        versions,
        nodeVersion,
      );
      verifyGatewayImagePin(generated, versions, nodeVersion);
      writeFileSync(file, generated);
    } else verifyGatewayImagePin(dockerfile, versions, nodeVersion);
    console.log(
      `The gateway image is pinned to ${gatewayNodeImage(versions, nodeVersion)}.`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
