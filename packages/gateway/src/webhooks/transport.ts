import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { Context, Effect, Layer, Schema } from "effect";
import type { NetworkAddress, VettedDestination } from "./destination";

export class WebhookRequestFailed extends Schema.TaggedError<WebhookRequestFailed>()(
  "WebhookRequestFailed",
  { reason: Schema.Literals(["connection_failed", "tls_failed"]) },
) {}

// The socket connects to the addresses that were checked, whatever the name
// resolves to by now: no second lookup an attacker's DNS could answer
// differently.
const pinnedTo =
  (addresses: ReadonlyArray<NetworkAddress>): LookupFunction =>
  (_host, options, callback) => {
    if (options.all) return callback(null, [...addresses]);
    const first = addresses[0]!;
    callback(null, first.address, first.family);
  };

const isTlsFailure = (code: unknown) =>
  typeof code === "string" &&
  (code.startsWith("ERR_TLS") ||
    code.startsWith("ERR_SSL") ||
    code.includes("CERT") ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE");

export interface WebhookRequest {
  readonly destination: VettedDestination;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

// POSTs one delivery and answers the response's status. Redirects are not
// followed (a 3xx is the status), the response body is never read, and each
// request has a connection of its own. The caller bounds it in time;
// interruption destroys the socket.
export class WebhookTransport extends Context.Service<
  WebhookTransport,
  {
    post(request: WebhookRequest): Effect.Effect<number, WebhookRequestFailed>;
  }
>()("@kithwire/gateway/webhooks/WebhookTransport") {
  static readonly layer = Layer.succeed(
    WebhookTransport,
    WebhookTransport.of({
      post: ({ destination: { url, addresses }, headers, body }) =>
        Effect.callback<number, WebhookRequestFailed>((resume) => {
          const send = url.protocol === "https:" ? httpsRequest : httpRequest;
          const request = send(
            url,
            {
              method: "POST",
              agent: false,
              lookup: pinnedTo(addresses),
              headers: {
                ...headers,
                "content-length": Buffer.byteLength(body),
              },
            },
            (response) => {
              resume(Effect.succeed(response.statusCode ?? 0));
              response.destroy();
            },
          );
          request.once("error", (error: NodeJS.ErrnoException) =>
            resume(
              Effect.fail(
                new WebhookRequestFailed({
                  reason: isTlsFailure(error.code)
                    ? "tls_failed"
                    : "connection_failed",
                }),
              ),
            ),
          );
          request.end(body);
          return Effect.sync(() => {
            request.destroy();
          });
        }),
    }),
  );
}
