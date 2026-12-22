import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);

test("Compose smoke removes only its own image tags and fixture config on success and failed init", async (t) => {
  for (const failed of [false, true]) {
    const directory = mkdtempSync(join(tmpdir(), "kithwire-rustfs-cleanup-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const trace = join(directory, "trace");
    const runtime = join(directory, "container");
    writeFileSync(
      runtime,
      `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.KITHWIRE_RUNTIME_TRACE, JSON.stringify(args) + "\\n");
if (process.env.KITHWIRE_INIT_FAIL === "1" && args[0] === "compose" && args.includes("up") && args.includes("rustfs-init")) process.exit(23);
if (args[0] === "compose" && args.includes("ps")) console.log("fixture-init");
if (args[0] === "inspect") console.log(args.includes("{{.State.Status}}") ? "exited" : "0");
if (args.includes("operator:reset-password")) console.log(process.env.CONSOLE_PUBLIC_URL + "/console/set-password/#token=fixture-link");
if (args[0] === "compose" && args.includes("logs")) console.log("Deployment owner " + process.env.KITHWIRE_OWNER_EMAIL + " has no password yet.");
`,
      { mode: 0o700 },
    );
    const operation = run(
      "/bin/bash",
      [new URL("./rustfs-container.sh", import.meta.url).pathname],
      {
        env: {
          PATH: process.env.PATH,
          KITHWIRE_CONTAINER_RUNTIME: runtime,
          KITHWIRE_RUNTIME_TRACE: trace,
          KITHWIRE_INIT_FAIL: failed ? "1" : "0",
        },
      },
    );
    if (failed) await assert.rejects(operation, { code: 23 });
    else await operation;
    const calls = readFileSync(trace, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const removals = calls.filter(
      (args) => args[0] === "image" && args[1] === "rm",
    );
    assert.equal(removals.length, 2);
    assert.match(
      removals[0][2],
      /^kithwire-rustfs-regression-\d+-initializer:local$/,
    );
    const project = removals[0][2].replace(/-initializer:local$/, "");
    assert.equal(removals[0][3], `${project}-gateway:local`);
    assert.deepEqual(removals[1], ["image", "rm", `${project}-rustfs:latest`]);
    const down = calls.find((args) => args.includes("down"));
    // The deployable stack, and never a developer's own deploy/.env.
    assert.ok(down.includes("deploy/docker-compose.yml"));
    const override = down[down.lastIndexOf("-f") + 1];
    assert.equal(
      dirname(down[down.indexOf("--env-file") + 1]),
      dirname(override),
    );
    assert.equal(existsSync(dirname(override)), false);
  }
});
