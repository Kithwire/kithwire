/** The example backend's Admin API client. Backend-only: never import this from a client. */
import { createKithwireServer, type KithwireServer } from "@kithwire/server";
import { config } from "./config";

export const kithwireWith = (apiKey: string): KithwireServer =>
  createKithwireServer({
    baseUrl: config.gatewayUrl,
    apiKey,
    applicationId: config.applicationId,
  });
