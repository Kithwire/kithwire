import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { seedWithGateway } from "../ci-seed-process.mjs";

async function blockedSeed(t, gateway, options) {
  const directory = await mkdtemp(
    join(tmpdir(), "kithwire-seed-process-test-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pidFile = join(directory, "pid");
  const operation = seedWithGateway(
    { ...process.env, KITHWIRE_FAKE_SEED_PID: pidFile },
    gateway,
    {
      command: process.execPath,
      args: [
        "--input-type=module",
        "-e",
        'import {writeFileSync} from "node:fs"; writeFileSync(process.env.KITHWIRE_FAKE_SEED_PID,String(process.pid)); setInterval(()=>{},1000);',
      ],
      ...options,
    },
  );
  let pid;
  const started = Date.now();
  while (!pid && Date.now() - started < 1000) {
    try {
      pid = Number(await readFile(pidFile, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  assert.ok(pid, "fake blocked seed started");
  return { pid, operation };
}

async function assertStopped(pid) {
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      assert.equal(error.code, "ESRCH");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("owned blocked seed process remained alive");
}

test("gateway death terminates a blocked owned seed before its timeout", async (t) => {
  let alive = true;
  const seed = await blockedSeed(
    t,
    { isAlive: () => alive },
    {
      timeoutMs: 2000,
      intervalMs: 10,
    },
  );
  alive = false;
  await assert.rejects(seed.operation, /Gateway exited during session seeding/);
  await assertStopped(seed.pid);
});

test("a blocked seed has a bounded timeout and is terminated", async (t) => {
  const seed = await blockedSeed(
    t,
    { isAlive: () => true },
    {
      timeoutMs: 1500,
      intervalMs: 10,
    },
  );
  await assert.rejects(seed.operation, /Session seeding timed out/);
  await assertStopped(seed.pid);
});

test("a successful seed exits cleanly and a failed seed remains a failure", async () => {
  for (const code of [0, 7]) {
    const operation = seedWithGateway(
      process.env,
      { isAlive: () => true },
      {
        command: process.execPath,
        args: ["-e", `process.exit(${code})`],
        timeoutMs: 1000,
      },
    );
    if (code === 0) await operation;
    else await assert.rejects(operation, /Session seeding failed: 7/);
  }
});
