// The gateway's own RustFS identity: a user that can read and write objects in
// one bucket and nothing else, so the gateway never holds RustFS's root
// credential. Three calls to RustFS's admin API, each safe to repeat: the
// policy is replaced, the user's secret is set (which is how it is rotated),
// and the policy is attached. Written against the API rather than `rc`
// because the initializer image carries no RustFS CLI.
import { createHash, createHmac } from "node:crypto";

const ADMIN = "/rustfs/admin/v3";
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const encode = (text) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * What the gateway does with storage: objects under the two prefixes it
 * writes (`uploads/`, where presigned PUTs land, and `apps/`, where it copies
 * attachments), and finding the bucket. ListBucket lets a HEAD of a missing
 * key answer 404 rather than 403.
 */
export function gatewayBucketPolicy(bucket) {
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
        Resource: [
          `arn:aws:s3:::${bucket}/uploads/*`,
          `arn:aws:s3:::${bucket}/apps/*`,
        ],
      },
      {
        Effect: "Allow",
        Action: ["s3:GetBucketLocation", "s3:ListBucket"],
        Resource: [`arn:aws:s3:::${bucket}`],
      },
    ],
  };
}

/**
 * The gateway credential the initializer should create, or undefined when
 * none is asked for (development, where the gateway uses the root credential
 * of a loopback-only RustFS). RustFS's own limits are checked here so a
 * refusal names the setting instead of an admin API error.
 */
export function gatewayCredential(environment, root) {
  const accessKey = environment.RUSTFS_GATEWAY_ACCESS_KEY ?? "";
  const secretKey = environment.RUSTFS_GATEWAY_SECRET_KEY ?? "";
  if (accessKey === "" && secretKey === "") return undefined;
  if (accessKey === "" || secretKey === "")
    throw new Error(
      "RUSTFS_GATEWAY_ACCESS_KEY and RUSTFS_GATEWAY_SECRET_KEY must be set together",
    );
  if (!/^[A-Za-z0-9_.-]{3,20}$/.test(accessKey))
    throw new Error(
      "RUSTFS_GATEWAY_ACCESS_KEY must be 3 to 20 letters, digits, '_', '.' or '-'",
    );
  if (secretKey.length < 8 || secretKey.length > 40)
    throw new Error("RUSTFS_GATEWAY_SECRET_KEY must be 8 to 40 characters");
  if (accessKey === root.accessKeyId)
    throw new Error(
      "RUSTFS_GATEWAY_ACCESS_KEY must differ from the RustFS root user: the gateway gets its own bucket-scoped credential",
    );
  if (secretKey === root.secretAccessKey)
    throw new Error(
      "RUSTFS_GATEWAY_SECRET_KEY must differ from the RustFS root password",
    );
  return { accessKey, secretKey };
}

/** AWS Signature Version 4 headers for one admin request. */
export function signedAdminHeaders(request, config, now = new Date()) {
  const url = new URL(request.url);
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = sha256(request.body);
  const headers = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  const names = Object.keys(headers).sort();
  const query = [...url.searchParams]
    .map(([name, value]) => `${encode(name)}=${encode(value)}`)
    .sort()
    .join("&");
  const canonical = [
    request.method,
    url.pathname,
    query,
    ...names.map((name) => `${name}:${headers[name]}`),
    "",
    names.join(";"),
    payloadHash,
  ].join("\n");
  const scope = `${date}/${config.region}/s3/aws4_request`;
  const signingKey = ["s3", "aws4_request"].reduce(
    hmac,
    hmac(hmac(`AWS4${config.secretAccessKey}`, date), config.region),
  );
  const signature = hmac(
    signingKey,
    ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n"),
  ).toString("hex");
  return {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

async function adminPut(config, path, parameters, body, signal, extraHeaders) {
  const url = new URL(`${config.endpoint}${ADMIN}/${path}`);
  for (const [name, value] of Object.entries(parameters))
    url.searchParams.set(name, value);
  const request = { method: "PUT", url: url.href, body };
  const response = await fetch(url, {
    method: "PUT",
    headers: { ...signedAdminHeaders(request, config), ...extraHeaders },
    body,
    signal,
  });
  // The body may quote the request; the status and RustFS's error code are
  // enough to act on, and neither holds a credential.
  const text = await response.text();
  if (!response.ok)
    throw new Error(
      `RustFS admin ${path}: HTTP ${response.status} ${/"(?:Code|code)":"(\w+)"/.exec(text)?.[1] ?? ""}`.trim(),
    );
}

/** Creates or updates the gateway's user, limited to `config.bucket`. */
export async function provisionGatewayCredential(config, credential) {
  const signal = AbortSignal.timeout(config.timeoutMs);
  const policy = `kithwire-gateway-${config.bucket}`;
  await adminPut(
    config,
    "add-canned-policy",
    { name: policy },
    Buffer.from(JSON.stringify(gatewayBucketPolicy(config.bucket))),
    signal,
    { "content-type": "application/json" },
  );
  await adminPut(
    config,
    "add-user",
    { accessKey: credential.accessKey },
    Buffer.from(
      JSON.stringify({ secretKey: credential.secretKey, status: "enabled" }),
    ),
    signal,
    { "content-type": "application/json" },
  );
  await adminPut(
    config,
    "set-user-or-group-policy",
    {
      policyName: policy,
      userOrGroup: credential.accessKey,
      isGroup: "false",
    },
    Buffer.alloc(0),
    signal,
  );
}
