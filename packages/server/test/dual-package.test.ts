import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "tsup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

interface Seen {
  instanceOfKithwireError: boolean[];
  isKithwireError: boolean[];
  isKithwireApiError: boolean[];
  codes: (string | null)[];
}

interface Report {
  separateCopies: boolean;
  esmErrorsSeenByCjs: Seen;
  cjsErrorsSeenByEsm: Seen;
  cjsErrorsSeenByCjs: Seen;
}

// A program whose own code imports this package while a dependency requires
// it holds two copies of every class. The package is built both ways here, as
// tsup.config.ts builds it, and one Node process loads both builds.
describe("the ESM and CommonJS builds in one process", () => {
  let directory = "";
  let report: Report | undefined;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "kithwire-server-builds-"));
    await build({
      config: false,
      entry: { index: here("../src/index.ts") },
      format: ["esm", "cjs"],
      outDir: directory,
      dts: false,
      silent: true,
    });
    const { stdout } = await run(process.execPath, [
      here("./fixtures/dual-package.mjs"),
      directory,
    ]);
    report = JSON.parse(stdout);
  }, 60_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const acrossCopies: Seen = {
    // Why the guards exist: the other copy's class does not know these errors.
    instanceOfKithwireError: [false, false, false],
    isKithwireError: [true, true, true],
    isKithwireApiError: [true, false, false],
    codes: ["not_found", "network", "aborted"],
  };

  it("are two copies of the classes", () => {
    expect(report?.separateCopies).toBe(true);
  });

  it("recognise each other's errors through the guards, not through instanceof", () => {
    expect(report?.esmErrorsSeenByCjs).toEqual(acrossCopies);
    expect(report?.cjsErrorsSeenByEsm).toEqual(acrossCopies);
  });

  it("agree with instanceof within one copy", () => {
    expect(report?.cjsErrorsSeenByCjs).toEqual({
      ...acrossCopies,
      instanceOfKithwireError: [true, true, true],
    });
  });
});
