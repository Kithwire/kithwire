import { Layer } from "effect";
import { IdentityRepository } from "../../src/db/identities";
import { postgresClientLayer } from "../../src/db/postgres-client";
import { GatewayConfig } from "../../src/config";
import { Metrics } from "../../src/observability/metrics";
import { testConfig } from "./gateway";
export const identityLayer = IdentityRepository.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(postgresClientLayer, Metrics.layer)),
  Layer.provideMerge(GatewayConfig.layer(testConfig())),
  Layer.orDie,
);
