import { fork, type ChildProcess } from "node:child_process";
import { queryObjects } from "node:v8";
import { ConnectionRecord } from "../src/ws/connection-record";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startMemoryGateway } from "./helpers/memory-gateway";
import { seedMemoryPairs } from "./helpers/memory-fixture";
import { metricValue } from "./helpers/metrics";

const COUNT = 2000;
const command = (child: ChildProcess, message: object) =>
  new Promise<void>((resolve, reject) => {
    child.once("message", (reply: { error?: string }) =>
      reply.error ? reject(new Error(reply.error)) : resolve(),
    );
    child.send(message);
  });
const collect = async () => {
  for (let i = 0; i < 6; i++) {
    global.gc!();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return process.memoryUsage().heapUsed;
};

it.skipIf(process.env["MEMORY_BUDGET"] !== "1")(
  "keeps idle pair connections within 5 KiB each and releases their heap",
  async () => {
    expect(
      global.gc,
      "Run with MEMORY_BUDGET=1 (Vitest enables --expose-gc)",
    ).toBeTypeOf("function");
    await resetDatabase();
    const tokens = await seedMemoryPairs(COUNT);
    const gateway = await startMemoryGateway();
    const child = fork(
      fileURLToPath(new URL("./helpers/memory-clients.ts", import.meta.url)),
      {
        execArgv: ["--import", "tsx"],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      },
    );
    const quiescent = async (count: number) => {
      await expect
        .poll(() => metricValue(gateway.httpUrl, "kithwire_ws_connections"))
        .toBe(count);
      await expect.poll(gateway.runtimeSize).toBe(0);
      if (count === 0)
        await expect
          .poll(
            () =>
              gateway.probe.statements.filter(
                (method) =>
                  method === "ParticipantRepository.getUserMemberships",
              ).length,
          )
          .toBe(COUNT);
      await expect.poll(() => gateway.probe.inFlight()).toBe(0);
      gateway.probe.clear();
    };
    try {
      // Warm identical memberships and authorization caches before measuring retained ownership.
      for (let warmup = 0; warmup < 3; warmup++) {
        await command(child, { action: "open", url: gateway.wsUrl, tokens });
        await quiescent(COUNT);
        await command(child, { action: "close" });
        await quiescent(0);
        await collect();
      }
      expect(queryObjects(ConnectionRecord)).toBe(0);
      const baseline = await collect();
      await command(child, { action: "open", url: gateway.wsUrl, tokens });
      await quiescent(COUNT);
      const idle = await collect();
      await command(child, { action: "close" });
      await quiescent(0);
      expect(queryObjects(ConnectionRecord)).toBe(0);
      const closed = await collect();
      const perSocket = (idle - baseline) / COUNT / 1024;
      const retainedAfterClose = (closed - baseline) / COUNT / 1024;
      process.stdout.write(
        JSON.stringify({
          sockets: COUNT,
          fixture: "pairs",
          heapKiBPerSocket: perSocket,
          retainedKiBPerSocketAfterClose: retainedAfterClose,
        }) + "\n",
      );
      expect(perSocket).toBeGreaterThan(0);
      expect(perSocket).toBeLessThanOrEqual(5);
      expect(retainedAfterClose).toBeLessThanOrEqual(0.5);
    } finally {
      child.kill();
      await gateway.stop();
    }
  },
  120_000,
);
