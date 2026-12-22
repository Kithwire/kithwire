import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { prepareBucket } from "../rustfs-bucket.mjs";

const config = {
  endpoint: "http://127.0.0.1:9000",
  bucket: "test",
  timeoutMs: 1_000,
};
const failure = (status) =>
  Object.assign(new Error("fixture-user fixture-secret"), {
    $metadata: { httpStatusCode: status },
  });

function readyHealth(t) {
  t.mock.method(globalThis, "fetch", async () => new Response());
}

for (const stage of ["head", "create", "confirmation"]) {
  test(`retries a 503 during bucket ${stage} and becomes ready`, async (t) => {
    readyHealth(t);
    let exists = stage === "head";
    let unavailable = true;
    let confirmed = false;
    await prepareBucket(config, {
      head: async () => {
        if (!exists) throw failure(404);
        if (stage !== "create" && unavailable) {
          unavailable = false;
          throw failure(503);
        }
        confirmed = true;
      },
      create: async () => {
        if (stage === "create" && unavailable) {
          unavailable = false;
          throw failure(503);
        }
        exists = true;
      },
    });
    assert.equal(confirmed, true);
  });
}

test("persistent S3 503s use the health check's remaining deadline without leaking credentials", async (t) => {
  let clock = 1_000;
  t.mock.method(Date, "now", () => clock);
  t.mock.method(globalThis, "fetch", async () => {
    clock += 800;
    return new Response();
  });
  let attempts = 0;
  await assert.rejects(
    prepareBucket(config, {
      head: async () => {
        attempts++;
        clock += 100;
        throw failure(503);
      },
      create: async () => assert.fail("must not create on 503"),
    }),
    { message: "RustFS bucket readiness timed out: S3 HTTP 503 (not ready)" },
  );
  assert.equal(attempts, 2);
});

for (const stage of ["head", "create"]) {
  test(`bucket ${stage} 403 fails immediately`, async (t) => {
    readyHealth(t);
    const denied = failure(403);
    let attempts = 0;
    await assert.rejects(
      prepareBucket(config, {
        head: async () => {
          attempts++;
          throw stage === "head" ? denied : failure(404);
        },
        create: async () => {
          throw denied;
        },
      }),
      (error) => error === denied,
    );
    assert.equal(attempts, 1);
  });
}

test("process exit during S3 startup fails before another attempt", async (t) => {
  readyHealth(t);
  let alive = true;
  let attempts = 0;
  await assert.rejects(
    prepareBucket(
      config,
      {
        head: async () => {
          attempts++;
          alive = false;
          throw failure(503);
        },
        create: async () => assert.fail("must not create on 503"),
      },
      () => alive,
    ),
    /exited before readiness/,
  );
  assert.equal(attempts, 1);
});

test("an in-flight S3 operation is aborted at the readiness deadline", async (t) => {
  readyHealth(t);
  let signal;
  await assert.rejects(
    prepareBucket(
      { ...config, timeoutMs: 40 },
      {
        head: async (_bucket, abortSignal) => {
          signal = abortSignal;
          await setTimeout(1_000, undefined, { signal });
          assert.fail("S3 call must be aborted");
        },
        create: async () => assert.fail("must not create after timeout"),
      },
    ),
    /RustFS bucket readiness timed out:/,
  );
  assert.equal(signal.aborted, true);
});
