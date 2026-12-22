import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { probeDatabase } from "./helpers/database";

const CHILD_SCRIPT = fileURLToPath(
  new URL("./helpers/start-and-stop.ts", import.meta.url),
);
const GATEWAY_DIRECTORY = fileURLToPath(new URL("..", import.meta.url));
const EXIT_DEADLINE_MS = 12_000;

interface ChildOutcome {
  exitCode: number | null;
  output: string;
}

function runUntilItEnds(args: string[]): Promise<ChildOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", CHILD_SCRIPT, ...args],
      { cwd: GATEWAY_DIRECTORY, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const deadline = setTimeout(() => child.kill("SIGKILL"), EXIT_DEADLINE_MS);
    child.on("error", reject);
    child.on("close", (exitCode) => {
      clearTimeout(deadline);
      resolve({ exitCode, output });
    });
  });
}

beforeAll(probeDatabase);

describe("stop()", () => {
  it("leaves nothing running when no client ever connected", async () => {
    const outcome = await runUntilItEnds([]);

    expect(outcome, outcome.output).toMatchObject({ exitCode: 0 });
  }, 20_000);

  it("leaves nothing running after it closed a connected client", async () => {
    const outcome = await runUntilItEnds(["--with-client"]);

    expect(outcome, outcome.output).toMatchObject({ exitCode: 0 });
  }, 20_000);
});
