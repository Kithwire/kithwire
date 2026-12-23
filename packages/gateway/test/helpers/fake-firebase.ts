import { createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";

// A service account as the Firebase console downloads it, with a key of its
// own.
export const serviceAccount = (projectId = "demo-project") => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const file = {
    type: "service_account",
    project_id: projectId,
    private_key_id: "0123456789abcdef",
    private_key: privateKey,
    client_email: `firebase-adminsdk@${projectId}.iam.gserviceaccount.com`,
    client_id: "1234567890",
    // Not Google's: a gateway that followed it would send its assertion here.
    token_uri: "https://attacker.example.test/token",
  };
  return { file, json: JSON.stringify(file), privateKey };
};

export interface SentPush {
  readonly project: string;
  readonly message: {
    readonly token: string;
    readonly data: Record<string, string>;
    readonly notification?: { title?: string; body?: string };
    readonly android?: Record<string, unknown>;
    readonly apns?: Record<string, unknown>;
  };
  // The one data key, parsed.
  readonly kithwire: Record<string, unknown>;
}

export interface Refusal {
  readonly status: number;
  readonly code?: string;
  readonly field?: string;
  readonly retryAfter?: number;
}

const errorBody = ({ status, code, field }: Refusal) => ({
  error: {
    code: status,
    message: "refused by the test",
    details: [
      ...(code === undefined
        ? []
        : [
            {
              "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
              errorCode: code,
            },
          ]),
      ...(field === undefined
        ? []
        : [
            {
              "@type": "type.googleapis.com/google.rpc.BadRequest",
              fieldViolations: [{ field, description: "invalid" }],
            },
          ]),
    ],
  },
});

// Google's token endpoint and the FCM v1 API on 127.0.0.1. It takes an
// assertion only from the service accounts it was told of, and a push only
// with a token it gave for the push's project.
export const startFakeFirebase = async () => {
  const accounts = new Map<string, { key: string; project: string }>();
  const issued = new Map<string, string>();
  const sent: Array<SentPush> = [];
  let answer: (push: SentPush, index: number) => Refusal | undefined = () =>
    undefined;
  let attempts = 0;

  const server = createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const reply = (status: number, value: unknown, retryAfter?: number) => {
        response.writeHead(status, {
          "content-type": "application/json",
          ...(retryAfter === undefined
            ? {}
            : { "retry-after": String(retryAfter) }),
        });
        response.end(JSON.stringify(value));
      };
      if (request.url === "/token") {
        const assertion = new URLSearchParams(body).get("assertion") ?? "";
        const claimed = jwt.decode(assertion) as { iss?: string } | null;
        const account = accounts.get(claimed?.iss ?? "");
        try {
          jwt.verify(assertion, account!.key, {
            algorithms: ["RS256"],
            audience: `${url()}/token`,
          });
        } catch {
          return reply(400, { error: "invalid_grant" });
        }
        const token = randomUUID();
        issued.set(token, account!.project);
        return reply(200, { access_token: token, expires_in: 3600 });
      }
      const project = /^\/v1\/projects\/([^/]+)\/messages:send$/.exec(
        request.url ?? "",
      )?.[1];
      const bearer = (request.headers.authorization ?? "").slice(7);
      if (project === undefined) return reply(404, {});
      if (issued.get(bearer) !== project) return reply(401, {});
      const { message } = JSON.parse(body) as Pick<SentPush, "message">;
      const push = {
        project,
        message,
        kithwire: JSON.parse(message.data["kithwire"]!),
      };
      const refusal = answer(push, attempts++);
      if (refusal !== undefined)
        return reply(refusal.status, errorBody(refusal), refusal.retryAfter);
      sent.push(push);
      reply(200, { name: `projects/${project}/messages/1` });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = () =>
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    endpoints: { tokenUrl: `${url()}/token`, fcmUrl: url() },
    // Pushes accepted, in arrival order.
    sent,
    to: (token: string) => sent.filter((push) => push.message.token === token),
    get tokensIssued() {
      return issued.size;
    },
    // Every send request that carried a valid token, refused ones included.
    get attempts() {
      return attempts;
    },
    trust({ file }: ReturnType<typeof serviceAccount>) {
      accounts.set(file.client_email, {
        project: file.project_id,
        key: createPublicKey(file.private_key)
          .export({ type: "spki", format: "pem" })
          .toString(),
      });
    },
    respond(next: typeof answer) {
      answer = next;
    },
    reset() {
      sent.length = 0;
      attempts = 0;
      answer = () => undefined;
      accounts.clear();
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};
