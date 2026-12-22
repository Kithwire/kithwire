// Loads the ESM and the CommonJS build of @kithwire/server from the directory
// given as its argument into this one process, makes each fail a call three
// ways, and prints what the other copy's guards say about those errors.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const directory = process.argv[2];
const esm = await import(pathToFileURL(join(directory, "index.mjs")).href);
const cjs = createRequire(import.meta.url)(join(directory, "index.js"));

const notFound = async () => ({
  status: 404,
  headers: { get: () => null },
  text: async () => JSON.stringify({ error: "User not found" }),
});
const refused = async () => {
  throw new TypeError("fetch failed");
};

const failureOf = async (sdk, fetch, options) => {
  const kithwire = sdk.createKithwireServer({
    baseUrl: "https://kithwire.test",
    apiKey: "kithwire_sk_test",
    applicationId: "demo",
    fetch,
    retry: { maxRetries: 0 },
  });
  try {
    await kithwire.users.get("alice", options);
  } catch (error) {
    return error;
  }
  throw new Error("The call succeeded");
};

const seenBy = async (maker, observer) => {
  const errors = [
    await failureOf(maker, notFound),
    await failureOf(maker, refused),
    await failureOf(maker, notFound, { signal: AbortSignal.abort() }),
  ];
  return {
    instanceOfKithwireError: errors.map(
      (error) => error instanceof observer.KithwireError,
    ),
    isKithwireError: errors.map((error) => observer.isKithwireError(error)),
    isKithwireApiError: errors.map((error) =>
      observer.isKithwireApiError(error),
    ),
    codes: errors.map(
      (error) =>
        ["not_found", "network", "aborted"].find((code) =>
          observer.isKithwireError(error, code),
        ) ?? null,
    ),
  };
};

console.log(
  JSON.stringify({
    separateCopies: esm.KithwireError !== cjs.KithwireError,
    esmErrorsSeenByCjs: await seenBy(esm, cjs),
    cjsErrorsSeenByEsm: await seenBy(cjs, esm),
    cjsErrorsSeenByCjs: await seenBy(cjs, cjs),
  }),
);
