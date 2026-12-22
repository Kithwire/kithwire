// Writes the REST API's OpenAPI document, generated from RestApi, to
// packages/gateway/openapi.json; `--check` fails when the committed file is
// stale. Schemathesis (scripts/schemathesis.sh) fuzzes the gateway against it.
import { readFileSync, writeFileSync } from "node:fs";
import { OpenApi } from "effect/http-api";
import { RestApi } from "../src/rest/api/api";

const TARGET = new URL("../openapi.json", import.meta.url);
const document = `${JSON.stringify(OpenApi.fromApi(RestApi), null, 2)}\n`;

if (process.argv.includes("--check")) {
  if (readFileSync(TARGET, "utf8") !== document) {
    console.error(
      "packages/gateway/openapi.json is stale: run pnpm openapi:generate",
    );
    process.exit(1);
  }
} else writeFileSync(TARGET, document);
