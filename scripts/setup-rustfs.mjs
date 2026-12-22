import { setupRustfs } from "./rustfs-client.mjs";
import { readEnvironment } from "./rustfs-config.mjs";
import { rustfsEndpoint } from "./rustfs-endpoint.mjs";

try {
  const environment = readEnvironment();
  const containerMode = process.argv.includes("--container-network");
  const aliasIndex = process.argv.indexOf("--host-alias");
  if (containerMode || aliasIndex >= 0) {
    let container;
    if (containerMode) {
      let input = "";
      for await (const chunk of process.stdin) input += chunk;
      container = JSON.parse(input);
    }
    environment.S3_ENDPOINT = rustfsEndpoint(environment.S3_ENDPOINT, {
      container,
      hostAlias: aliasIndex >= 0 ? process.argv[aliasIndex + 1] : undefined,
    });
  }
  await setupRustfs(environment);
} catch (error) {
  console.error(
    `Object storage setup failed: ${error.name} ${error.$metadata?.httpStatusCode ?? ""} ${error.message}`,
  );
  process.exitCode = 1;
}
