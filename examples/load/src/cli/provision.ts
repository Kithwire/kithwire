import { parseArgs } from "node:util";
import { DEFAULT_FIXTURE_PATH, type Fixture, writeFixture } from "../fixture";
import { provisionViaSql } from "../provision/direct-sql";
import { provisionViaServiceApi } from "../provision/service-api";
import { serviceClient } from "../provision/service-client";
import { parseShape, planFixture } from "../provision/shapes";
import { positiveInt, requireEnv } from "./values";

const { values } = parseArgs({
  options: {
    users: { type: "string" },
    "channel-shape": { type: "string" },
    channels: { type: "string" },
    agents: { type: "string" },
    "direct-sql": { type: "boolean", default: false },
    app: { type: "string", default: "loadtest" },
    prefix: { type: "string", default: "load" },
    gateway: { type: "string" },
    concurrency: { type: "string", default: "16" },
    out: { type: "string", default: DEFAULT_FIXTURE_PATH },
  },
});

const shape = parseShape(values["channel-shape"] ?? "");
const channels = positiveInt(values.channels, "--channels");
const plan = planFixture({
  shape,
  users: positiveInt(values.users, "--users"),
  channels,
  agents: values.agents ? positiveInt(values.agents, "--agents") : channels,
  prefix: values.prefix,
});
const gatewayUrl =
  values.gateway ??
  process.env["KITHWIRE_GATEWAY_URL"] ??
  "http://localhost:3100";
const startedAt = Date.now();

const provisioned = values["direct-sql"]
  ? await provisionViaSql(plan, {
      databaseUrl: requireEnv("DATABASE_URL"),
      applicationId: values.app,
      signingKeys: requireEnv("SESSION_SIGNING_KEYS"),
      nowMs: startedAt,
    })
  : await provisionViaServiceApi(
      plan,
      serviceClient({
        gatewayUrl,
        applicationId: values.app,
        apiKey: requireEnv("KITHWIRE_API_KEY"),
      }),
      positiveInt(values.concurrency, "--concurrency"),
    );

const fixture: Fixture = {
  version: 1,
  gatewayUrl,
  applicationId: values.app,
  mode: values["direct-sql"] ? "direct-sql" : "service-api",
  shape,
  createdAt: new Date(startedAt).toISOString(),
  ...provisioned,
};
writeFixture(values.out, fixture);
console.log(
  `Provisioned ${fixture.users.length} users and ${fixture.channels.length} ${values["channel-shape"]} channels via ${fixture.mode} in ${((Date.now() - startedAt) / 1000).toFixed(1)} s; wrote ${values.out}`,
);
