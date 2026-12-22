import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// The `packages:` section of a pnpm v9 lockfile: `name@version` to its
// resolution (the registry integrity hash, or a local directory).
function lockedPackages(lockfile, label) {
  if (!/^lockfileVersion: '9\.0'$/m.test(lockfile))
    throw new Error(`${label} is not a pnpm lockfile of version 9.0`);
  const start = lockfile.indexOf("\npackages:\n");
  const end = lockfile.indexOf("\nsnapshots:\n");
  if (start < 0 || end < start)
    throw new Error(`${label} has no packages section`);
  const packages = new Map();
  let name;
  for (const line of lockfile.slice(start, end).split("\n")) {
    const key = line.match(/^ {2}(\S.*):$/);
    if (key) name = key[1].replace(/^'(.*)'$/, "$1");
    const resolution = line.match(/^ {4}resolution: (\{.*\})$/);
    if (resolution && name !== undefined) packages.set(name, resolution[1]);
  }
  if (packages.size === 0) throw new Error(`${label} lists no packages`);
  return packages;
}

// `pnpm deploy` copies workspace packages into the image as `file:` entries.
const isWorkspacePackage = (name) => /@file:/.test(name);

export function verifyDeployedPackages(workspaceLockfile, deployedLockfile) {
  const locked = lockedPackages(workspaceLockfile, "The workspace lockfile");
  const deployed = lockedPackages(deployedLockfile, "The deployed lockfile");
  const unlocked = [...deployed]
    .filter(
      ([name, resolution]) =>
        !isWorkspacePackage(name) && locked.get(name) !== resolution,
    )
    .map(([name]) => name);
  if (unlocked.length > 0)
    throw new Error(
      `${unlocked.length} deployed package(s) are not the ones pnpm-lock.yaml pins: ${unlocked.join(", ")}`,
    );
  return deployed.size;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [mode, workspacePath, deployedPath, ...extra] = process.argv.slice(2);
    if (mode !== "--check" || !workspacePath || !deployedPath || extra.length)
      throw new Error(
        "Usage: deployed-lockfile.mjs --check WORKSPACE_LOCKFILE DEPLOYED_LOCKFILE",
      );
    const count = verifyDeployedPackages(
      readFileSync(workspacePath, "utf8"),
      readFileSync(deployedPath, "utf8"),
    );
    console.log(`All ${count} deployed packages match pnpm-lock.yaml.`);
  } catch (error) {
    console.error(`Deployed dependency check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
