import { afterAll, beforeAll, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { startPostgresProxy, type TcpProxy } from "./helpers/tcp-proxy";
import { createTestClient, waitForMessage } from "./helpers/ws-client";

const CONNECTION_LIMIT = 2;
const DATABASE_LATENCY_MS = 200;

let proxy: TcpProxy;
let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  proxy = await startPostgresProxy();
  gateway = await startTestGateway({
    databaseUrl: proxy.databaseUrl,
    wsMaxConnectionsPerUser: CONNECTION_LIMIT,
  });
  proxy.setLatency(DATABASE_LATENCY_MS);
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await proxy?.close();
}, 15000);

async function connect(token: string) {
  const ws = await createTestClient(gateway.wsUrl, token);
  await waitForMessage(ws, "connection.established");
  return ws;
}

it("does not lock a user out after sockets close during connection setup", async () => {
  const token = await generateTestJWT("abandoning-user");

  for (let i = 0; i < CONNECTION_LIMIT; i++) {
    const ws = await createTestClient(gateway.wsUrl, token);
    ws.close();
  }

  // Started last and through the same delayed queries, so it finishes last.
  await connect(token);

  await connect(token);
}, 30000);
