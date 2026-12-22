import { WS_TOKEN_PROTOCOL_PREFIX } from "@kithwire/chat-core";
import type { Config } from "../config";
// Only the request target is read, so any base does.
export const requestUrl = (request: { readonly url: string }) =>
  new URL(request.url, "http://gateway.invalid");

// The one session token offered as a kithwire-token.<jwt> subprotocol.
const protocolToken = (header: string | undefined): string | undefined => {
  const tokens = (header ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.startsWith(WS_TOKEN_PROTOCOL_PREFIX));
  return tokens.length === 1
    ? tokens[0]?.slice(WS_TOKEN_PROTOCOL_PREFIX.length)
    : undefined;
};

// The session token of an upgrade request: from Sec-WebSocket-Protocol, or
// from ?token= while WS_ALLOW_QUERY_TOKEN keeps the legacy form on. Only a
// Kithwire Session is a credential here: an API key in either place fails
// session verification, and one in Authorization is not read at all.
interface CredentialRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

export const credentialToken = (
  request: CredentialRequest,
  config: Config,
): string | undefined => {
  const token =
    protocolToken(request.headers["sec-websocket-protocol"]) ??
    (config.wsAllowQueryToken
      ? requestUrl(request).searchParams.get("token")
      : null);
  return token || undefined;
};
