import { fetchReady, waitForReadiness } from "./service-readiness.mjs";

export async function prepareBucket(config, operations, isAlive = () => true) {
  const deadline = Date.now() + config.timeoutMs;
  await waitForReadiness({
    name: "RustFS",
    timeoutMs: config.timeoutMs,
    isAlive,
    probe: async (timeout) => {
      const response = await fetchReady(
        `${config.endpoint}/health/ready`,
        timeout,
      );
      await response.arrayBuffer();
    },
  });
  const notReady = new Error("S3 HTTP 503 (not ready)");
  await waitForReadiness({
    name: "RustFS bucket",
    timeoutMs: Math.max(0, deadline - Date.now()),
    isAlive,
    shouldRetry: (error) => error === notReady || error.name === "TimeoutError",
    probe: async (timeout) => {
      const signal = AbortSignal.timeout(Math.max(1, Math.floor(timeout)));
      try {
        await ensureBucket(config.bucket, operations, signal);
      } catch (error) {
        // The health endpoint can succeed before the S3 object layer is ready.
        // Keep server-provided messages (which may contain secrets) out of the
        // eventual readiness timeout diagnostic.
        if (error.$metadata?.httpStatusCode === 503) throw notReady;
        signal.throwIfAborted();
        throw error;
      }
    },
  });
}

async function ensureBucket(bucket, operations, signal) {
  try {
    await operations.head(bucket, signal);
  } catch (error) {
    if (error.$metadata?.httpStatusCode !== 404) throw error;
    try {
      await operations.create(bucket, signal);
    } catch (creationError) {
      if (creationError.name !== "BucketAlreadyOwnedByYou") throw creationError;
    }
    await operations.head(bucket, signal);
  }
}
