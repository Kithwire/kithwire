import WebSocket from "ws";
import { startTestGateway } from "./gateway";
import { generateTestJWT } from "./jwt";

// Child process for the shutdown test: starts a gateway, optionally connects
// one client, stops it, and then must end on its own.
const gateway = await startTestGateway();

if (process.argv.includes("--with-client")) {
  const token = await generateTestJWT("child_user");
  const client = new WebSocket(gateway.wsUrl, [
    "kithwire",
    `kithwire-token.${token}`,
  ]);
  await new Promise<void>((resolve, reject) => {
    client.on("error", reject);
    client.on("message", (data) => {
      if (JSON.parse(data.toString()).type === "connection.established")
        resolve();
    });
  });
}

await gateway.stop();
