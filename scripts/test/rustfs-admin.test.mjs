// The parts of the gateway's RustFS credential that need no server. That a
// real RustFS accepts the calls, and that the credential it creates is limited
// to the bucket, is scripts/test/rustfs-container.sh.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import {
  gatewayBucketPolicy,
  gatewayCredential,
  provisionGatewayCredential,
  signedAdminHeaders,
} from "../rustfs-admin.mjs";

const root = { accessKeyId: "fixture-root", secretAccessKey: "fixture-root-1" };

test("no gateway credential is created unless both settings are given", () => {
  assert.equal(gatewayCredential({}, root), undefined);
  assert.equal(
    gatewayCredential(
      { RUSTFS_GATEWAY_ACCESS_KEY: "", RUSTFS_GATEWAY_SECRET_KEY: "" },
      root,
    ),
    undefined,
  );
  assert.deepEqual(
    gatewayCredential(
      {
        RUSTFS_GATEWAY_ACCESS_KEY: "kithwire-gateway",
        RUSTFS_GATEWAY_SECRET_KEY: "fixture-gateway-1",
      },
      root,
    ),
    { accessKey: "kithwire-gateway", secretKey: "fixture-gateway-1" },
  );
});

test("a gateway credential RustFS would refuse, or the root one, names its setting and no value", () => {
  const refusal = (accessKey, secretKey) => {
    try {
      gatewayCredential(
        {
          RUSTFS_GATEWAY_ACCESS_KEY: accessKey,
          RUSTFS_GATEWAY_SECRET_KEY: secretKey,
        },
        root,
      );
    } catch (error) {
      for (const value of [accessKey, secretKey, root.secretAccessKey])
        if (value.length > 2) assert.ok(!error.message.includes(value));
      return error.message;
    }
    assert.fail("accepted");
  };
  assert.match(refusal("kithwire-gateway", ""), /must be set together/);
  assert.match(refusal("", "fixture-gateway-1"), /must be set together/);
  assert.match(refusal("ab", "fixture-gateway-1"), /RUSTFS_GATEWAY_ACCESS_KEY/);
  assert.match(
    refusal("a".repeat(21), "fixture-gateway-1"),
    /RUSTFS_GATEWAY_ACCESS_KEY/,
  );
  assert.match(
    refusal("kithwire gateway", "fixture-gateway-1"),
    /RUSTFS_GATEWAY_ACCESS_KEY/,
  );
  assert.match(
    refusal("kithwire-gateway", "short"),
    /RUSTFS_GATEWAY_SECRET_KEY/,
  );
  assert.match(
    refusal("kithwire-gateway", "s".repeat(41)),
    /RUSTFS_GATEWAY_SECRET_KEY/,
  );
  assert.match(
    refusal(root.accessKeyId, "fixture-gateway-1"),
    /must differ from the RustFS root user/,
  );
  assert.match(
    refusal("kithwire-gateway", root.secretAccessKey),
    /must differ from the RustFS root password/,
  );
});

test("the gateway's policy names the upload and attachment prefixes of one bucket and no administrative action", () => {
  const policy = gatewayBucketPolicy("kithwire-uploads");
  const resources = policy.Statement.flatMap(({ Resource }) => Resource);
  assert.deepEqual(resources.sort(), [
    "arn:aws:s3:::kithwire-uploads",
    "arn:aws:s3:::kithwire-uploads/apps/*",
    "arn:aws:s3:::kithwire-uploads/uploads/*",
  ]);
  const actions = policy.Statement.flatMap(({ Action }) => Action);
  assert.deepEqual(actions.sort(), [
    "s3:DeleteObject",
    "s3:GetBucketLocation",
    "s3:GetObject",
    "s3:ListBucket",
    "s3:PutObject",
  ]);
  assert.ok(policy.Statement.every(({ Effect }) => Effect === "Allow"));
});

test("an admin request is signed over its method, path, sorted query, host and body", () => {
  const config = {
    region: "us-east-1",
    accessKeyId: "fixture-root",
    secretAccessKey: "fixture-root-1",
  };
  const request = {
    method: "PUT",
    url: "http://rustfs:9000/rustfs/admin/v3/set-user-or-group-policy?policyName=p&userOrGroup=u&isGroup=false",
    body: Buffer.alloc(0),
  };
  const now = new Date("2026-01-02T03:04:05.678Z");
  const headers = signedAdminHeaders(request, config, now);
  assert.equal(headers["x-amz-date"], "20260102T030405Z");
  assert.equal(
    headers["x-amz-content-sha256"],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.match(
    headers.authorization,
    /^AWS4-HMAC-SHA256 Credential=fixture-root\/20260102\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/,
  );
  const signature = (changed) =>
    signedAdminHeaders({ ...request, ...changed }, config, now).authorization;
  // Query order does not matter; everything else signed does.
  assert.equal(
    signature({
      url: "http://rustfs:9000/rustfs/admin/v3/set-user-or-group-policy?userOrGroup=u&isGroup=false&policyName=p",
    }),
    headers.authorization,
  );
  for (const changed of [
    { method: "POST" },
    { url: request.url.replace("userOrGroup=u", "userOrGroup=v") },
    { url: request.url.replace("rustfs:9000", "other:9000") },
    { body: Buffer.from("x") },
  ])
    assert.notEqual(signature(changed), headers.authorization);
  assert.ok(!headers.authorization.includes(config.secretAccessKey));
});

test("provisioning sends plain JSON for add-user and attaches the canned policy", async (t) => {
  const seen = [];
  const http = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    seen.push({
      method: request.method,
      url: request.url,
      contentType: request.headers["content-type"],
      body: Buffer.concat(chunks).toString("utf8"),
    });
    response.writeHead(200).end();
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => http.close(resolve)));
  const config = {
    endpoint: `http://127.0.0.1:${http.address().port}`,
    region: "us-east-1",
    bucket: "kithwire-uploads",
    timeoutMs: 5_000,
    ...root,
  };
  await provisionGatewayCredential(config, {
    accessKey: "kithwire-gateway",
    secretKey: "fixture-gateway-1",
  });
  assert.deepEqual(
    seen.map(({ method, url }) => `${method} ${url}`),
    [
      "PUT /rustfs/admin/v3/add-canned-policy?name=kithwire-gateway-kithwire-uploads",
      "PUT /rustfs/admin/v3/add-user?accessKey=kithwire-gateway",
      "PUT /rustfs/admin/v3/set-user-or-group-policy?policyName=kithwire-gateway-kithwire-uploads&userOrGroup=kithwire-gateway&isGroup=false",
    ],
  );
  assert.equal(seen[0].contentType, "application/json");
  assert.deepEqual(
    JSON.parse(seen[0].body),
    gatewayBucketPolicy("kithwire-uploads"),
  );
  assert.equal(seen[1].contentType, "application/json");
  assert.deepEqual(JSON.parse(seen[1].body), {
    secretKey: "fixture-gateway-1",
    status: "enabled",
  });
  assert.equal(seen[2].body, "");
});

test("a refused admin call reports its status and RustFS's code, never a credential", async (t) => {
  const seen = [];
  const http = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    request.resume();
    const refuse = request.url.includes("add-user");
    response
      .writeHead(refuse ? 403 : 200, { "content-type": "application/json" })
      .end(
        refuse
          ? '{"Code":"XAdminInvalidSecretKey","Message":"fixture-root-1 fixture-gateway-1"}'
          : "",
      );
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => http.close(resolve)));
  const config = {
    endpoint: `http://127.0.0.1:${http.address().port}`,
    region: "us-east-1",
    bucket: "kithwire-uploads",
    timeoutMs: 5_000,
    ...root,
  };
  await assert.rejects(
    provisionGatewayCredential(config, {
      accessKey: "kithwire-gateway",
      secretKey: "fixture-gateway-1",
    }),
    (error) => {
      assert.equal(
        error.message,
        "RustFS admin add-user: HTTP 403 XAdminInvalidSecretKey",
      );
      return true;
    },
  );
  // The policy is written before the user; the attachment never happened.
  assert.deepEqual(seen, [
    "PUT /rustfs/admin/v3/add-canned-policy?name=kithwire-gateway-kithwire-uploads",
    "PUT /rustfs/admin/v3/add-user?accessKey=kithwire-gateway",
  ]);
});
