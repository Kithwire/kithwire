import { createHmac, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export interface WebhookEnvelope {
  readonly id: string;
  readonly type: string;
  readonly application_id: string;
  readonly created_at: string;
  readonly data: Record<string, any>;
}

export interface ReceivedWebhook {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  // The request body as it arrived: what the signature covers.
  readonly body: string;
  readonly event: WebhookEnvelope;
}

// The status to answer with, "hang" to never answer, or a status that comes
// later: the request stays open until the test settles it.
export type Answer = number | "hang" | Promise<number>;
export type Respond = (request: ReceivedWebhook, index: number) => Answer;

export interface WebhookReceiver {
  readonly port: number;
  // http://127.0.0.1:<port>/hook
  readonly url: string;
  readonly requests: ReadonlyArray<ReceivedWebhook>;
  // The requests carrying events of `type`, in arrival order.
  of(type: string): ReadonlyArray<ReceivedWebhook>;
  respond(next: Respond): void;
  close(): Promise<void>;
}

// A real HTTP server on 127.0.0.1 that records every webhook it is sent.
export async function startWebhookReceiver(
  respond: Respond = () => 200,
): Promise<WebhookReceiver> {
  const requests: Array<ReceivedWebhook> = [];
  const hanging = new Set<ServerResponse>();
  let answer = respond;
  const server = createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const received: ReceivedWebhook = {
        path: request.url ?? "",
        headers: request.headers,
        body,
        event: JSON.parse(body) as WebhookEnvelope,
      };
      requests.push(received);
      const status = answer(received, requests.length - 1);
      if (status === "hang") {
        hanging.add(response);
        return;
      }
      const reply = (code: number) => {
        response.writeHead(code, { "content-type": "text/plain" });
        response.end("recorded");
      };
      if (typeof status === "number") return reply(status);
      hanging.add(response);
      void status.then((code) => {
        hanging.delete(response);
        if (!response.destroyed) reply(code);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    url: `http://127.0.0.1:${port}/hook`,
    requests,
    of: (type) => requests.filter((request) => request.event.type === type),
    respond(next) {
      answer = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const response of hanging) response.destroy();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

// A receiver's check, written from docs/webhooks.md and not from the
// gateway's signing code: the header's `v1` must be the HMAC-SHA256 of
// "<t>.<raw body>" under the endpoint's secret, compared in constant time,
// and `t` within the tolerance of the receiver's clock.
export function verifiesSignature(
  secret: string,
  header: string | undefined,
  body: string,
  nowSeconds: number,
  toleranceSeconds = 300,
): boolean {
  const parts = new Map(
    (header ?? "").split(",").map((part) => {
      const at = part.indexOf("=");
      return [part.slice(0, at), part.slice(at + 1)] as const;
    }),
  );
  const timestamp = parts.get("t") ?? "";
  const signature = parts.get("v1") ?? "";
  if (!/^\d+$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature))
    return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
