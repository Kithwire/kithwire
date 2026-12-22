import WebSocket from "ws";
import { expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { metricValue } from "./helpers/metrics";

it("stops with authentication blocked and closes the pending TCP upgrade", async () => {
  await resetDatabase();
  const token = await generateTestJWT("record-shutdown-auth");
  const gateway = await startTestGateway({});
  const pool = createFixturePool();
  const lock = await pool.connect();
  let socket: WebSocket | undefined;
  try {
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE");
    socket = new WebSocket(gateway.wsUrl, [
      "kithwire",
      `kithwire-token.${token}`,
    ]);
    socket.on("error", () => {});
    const closed = new Promise<number>((resolve) =>
      socket!.once("close", resolve),
    );
    await expect
      .poll(() => metricValue(gateway.httpUrl, "kithwire_ws_connection_setups"))
      .toBe(1);
    await gateway.stop();
    expect(await closed).toBe(1006);
  } finally {
    socket?.terminate();
    await lock.query("ROLLBACK");
    lock.release();
    await gateway.stop();
    await pool.end();
  }
}, 5000);
