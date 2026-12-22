import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);

function runtimeFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "kithwire-rustfs-runtime-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const trace = join(directory, "trace");
  writeFileSync(join(directory, "node"), "#!/bin/sh\nexit 1\n", {
    mode: 0o700,
  });
  writeFileSync(
    join(directory, "podman"),
    `#!/bin/bash
printf '%s\\n' "$@" >> "$KITHWIRE_RUNTIME_TRACE"
printf 'endpoint=%s\\n' "\${S3_ENDPOINT:-default}" >> "$KITHWIRE_RUNTIME_TRACE"
if [ "$1" = inspect ] && [ "$2" = kithwire-rustfs-1 ]; then exit 1; fi
exit 0
`,
    { mode: 0o700 },
  );
  return {
    trace,
    environment: {
      PATH: `${directory}:${process.env.PATH}`,
      KITHWIRE_RUNTIME_TRACE: trace,
      KITHWIRE_RUSTFS_INIT_IMAGE: "fixture-init:local",
    },
  };
}

test("container fallback honors an explicit container and forwards credential names without exposing values", async (t) => {
  const { trace, environment } = runtimeFixture(t);
  await run(
    "/bin/bash",
    [new URL("../setup-rustfs.sh", import.meta.url).pathname],
    {
      env: {
        ...environment,
        RUSTFS_CONTAINER: "custom-rustfs",
        RUSTFS_ACCESS_KEY: "fixture-access",
        RUSTFS_SECRET_KEY: "fixture-secret",
        S3_ACCESS_KEY: "",
        S3_SECRET_KEY: "",
        S3_BUCKET: "custom-bucket",
      },
    },
  );
  const calls = readFileSync(trace, "utf8");
  assert.match(calls, /compose\nbuild\nrustfs-init/);
  assert.match(calls, /--network\ncontainer:custom-rustfs/);
  assert.match(calls, /-e\nRUSTFS_ACCESS_KEY/);
  assert.match(calls, /-e\nRUSTFS_SECRET_KEY/);
  assert.match(calls, /-e\nS3_ACCESS_KEY/);
  assert.match(calls, /-e\nS3_SECRET_KEY/);
  assert.match(calls, /fixture-init:local/);
  assert.doesNotMatch(calls, /fixture-secret|fixture-access/);
});

test("container fallback preserves a configured non-default storage endpoint", async (t) => {
  const { trace, environment } = runtimeFixture(t);
  await run(
    "/bin/bash",
    [new URL("../setup-rustfs.sh", import.meta.url).pathname],
    {
      env: {
        ...environment,
        RUSTFS_CONTAINER: "custom-port-rustfs",
        S3_ENDPOINT: "http://127.0.0.1:19099",
      },
    },
  );
  const calls = readFileSync(trace, "utf8");
  assert.match(calls, /endpoint=http:\/\/127\.0\.0\.1:19099/);
  assert.match(calls, /-e\nS3_ENDPOINT/);
  assert.doesNotMatch(calls, /S3_ENDPOINT=http:\/\/127\.0\.0\.1:9000/);
});

test("fallback selects Podman and discovers underscore names when Compose cannot locate RustFS", async (t) => {
  const { trace, environment } = runtimeFixture(t);
  await run(
    "/bin/bash",
    [new URL("../setup-rustfs.sh", import.meta.url).pathname],
    { env: environment },
  );
  const calls = readFileSync(trace, "utf8");
  assert.match(calls, /compose\nps\n-q\nrustfs/);
  assert.match(
    calls,
    /inspect\nkithwire-rustfs-1[\s\S]*inspect\nkithwire_rustfs_1/,
  );
  assert.match(calls, /--network\ncontainer:kithwire_rustfs_1/);
});

test("Node without parseEnv falls back even when the AWS SDK can be resolved", async (t) => {
  const { trace, environment } = runtimeFixture(t);
  const directory = environment.PATH.split(":")[0];
  writeFileSync(
    join(directory, "node"),
    `#!/bin/bash
if [ "$1" = -e ]; then
  case "$2" in *parseEnv*) exit 1 ;; *) exit 0 ;; esac
fi
echo unsupported-host-node >> "$KITHWIRE_RUNTIME_TRACE"
exit 99
`,
    { mode: 0o700 },
  );
  await run(
    "/bin/bash",
    [new URL("../setup-rustfs.sh", import.meta.url).pathname],
    { env: environment },
  );
  const calls = readFileSync(trace, "utf8");
  assert.match(calls, /compose\nbuild\nrustfs-init/);
  assert.doesNotMatch(calls, /unsupported-host-node/);
});

test("without a discoverable container the fallback routes to the host", async (t) => {
  const { trace, environment } = runtimeFixture(t);
  const directory = environment.PATH.split(":")[0];
  writeFileSync(
    join(directory, "podman"),
    `#!/bin/bash
printf '%s\\n' "$@" >> "$KITHWIRE_RUNTIME_TRACE"
if [ "$1" = inspect ]; then exit 1; fi
exit 0
`,
    { mode: 0o700 },
  );
  await run(
    "/bin/bash",
    [new URL("../setup-rustfs.sh", import.meta.url).pathname],
    { env: environment },
  );
  const calls = readFileSync(trace, "utf8");
  assert.doesNotMatch(calls, /container:/);
  if (process.platform === "linux") assert.match(calls, /--network\nhost/);
  else assert.match(calls, /--host-alias\nhost\.containers\.internal/);
});

test("Linux host networking supports an empty setup-argument array under Bash nounset", async (t) => {
  const { trace, environment } = runtimeFixture(t);
  const directory = environment.PATH.split(":")[0];
  writeFileSync(join(directory, "uname"), '#!/bin/sh\nprintf "Linux\\n"\n', {
    mode: 0o700,
  });
  writeFileSync(
    join(directory, "podman"),
    `#!/bin/bash
printf '%s\\n' "$@" >> "$KITHWIRE_RUNTIME_TRACE"
if [ "$1" = inspect ]; then exit 1; fi
exit 0
`,
    { mode: 0o700 },
  );
  await run(
    "/bin/bash",
    [new URL("../setup-rustfs.sh", import.meta.url).pathname],
    { env: environment },
  );
  const calls = readFileSync(trace, "utf8");
  assert.match(calls, /--network\nhost/);
  assert.match(calls, /run[\s\S]*fixture-init:local/);
  assert.doesNotMatch(calls, /--host-alias|--container-network/);
});
