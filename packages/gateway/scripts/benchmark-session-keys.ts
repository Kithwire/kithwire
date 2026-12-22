import { randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import jwt from "jsonwebtoken";
import { compileSigningKeys, issueSessionToken } from "../src/auth/keys";

// Synthetic credentials, never configuration or live sessions. Pin the caller
// to its benchmark cores; each pair does the same verification work.
const keys = {
  active: "bench",
  keys: { bench: randomBytes(32).toString("hex") },
};
const compiled = compileSigningKeys(keys);
const now = 1_790_000_000;
const token = issueSessionToken(
  {
    applicationId: "bench",
    userId: "bench",
    sessionId: randomUUID(),
    expiresAt: (now + 3600) * 1000,
  },
  keys,
  now,
);
const options: jwt.VerifyOptions = {
  algorithms: ["HS256"],
  issuer: "kithwire",
  audience: "kithwire-client",
  clockTimestamp: now,
};
const iterations = 20_000;
for (const kind of ["string", "object", "object", "string"] as const) {
  const key = kind === "string" ? keys.keys.bench : compiled.keys["bench"]!;
  for (let i = 0; i < 2000; i++) jwt.verify(token, key, options);
  const start = performance.now();
  for (let i = 0; i < iterations; i++) jwt.verify(token, key, options);
  console.log(
    JSON.stringify({
      kind,
      iterations,
      nsPerVerify: Math.round(((performance.now() - start) * 1e6) / iterations),
    }),
  );
}
