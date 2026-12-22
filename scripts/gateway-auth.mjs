import { tsImport } from "tsx/esm/api";

/**
 * The gateway's own credential decoders, so setup scripts never re-implement
 * them. One tsImport, so the gateway modules share one copy of effect: schemas
 * from one copy do not decode in another.
 */
export async function loadGatewayAuth() {
  const auth = await tsImport(
    "../packages/gateway/scripts/auth-decoders.ts",
    import.meta.url,
  );
  return {
    parseSigningKeys: auth.parseSigningKeys,
    parseConsoleAuthSecret: auth.parseConsoleAuthSecret,
    parseConsoleEnabled: auth.parseConsoleEnabled,
    parseMetricsBearerToken: auth.parseMetricsBearerToken,
    isPublishedSecret: auth.isPublishedSecret,
  };
}
