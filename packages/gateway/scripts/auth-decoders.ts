// Setup scripts load this before any package is built (CI's first step,
// scripts/dev-credentials.mjs in a fresh checkout), so nothing it imports may
// reach @kithwire/chat-core, whose dist does not exist yet. src/config.ts does;
// its Console and secret rules live in src/console-rules.ts and
// src/auth/secret-rules.ts, which import nothing, so config.ts and these
// checks apply the same ones.
import { Result, type Schema } from "effect";
import { SigningKeys } from "../src/auth/keys";
import { decodeSecretJson } from "../src/auth/secret-json";
import { optionalSecretProblem, secretProblem } from "../src/auth/secret-rules";
import { parseSwitch, SWITCH_PROBLEM } from "../src/console-rules";

export { isPublishedSecret } from "../src/auth/secret-rules";

const decoder =
  <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  (text: string): S["Type"] =>
    Result.getOrThrowWith(
      decodeSecretJson(schema, text),
      (problem) => new Error(problem),
    );

export const parseSigningKeys = decoder(SigningKeys);

// CONSOLE_AUTH_SECRET: Better Auth's secret.
export const parseConsoleAuthSecret = (text: string): void => {
  const problem = text === "" ? "is not set" : secretProblem(text);
  if (problem !== undefined) throw new Error(problem);
};

// METRICS_BEARER_TOKEN: optional; unset or empty leaves /metrics open.
export const parseMetricsBearerToken = (text: string | undefined): void => {
  const problem = optionalSecretProblem(text);
  if (problem !== undefined) throw new Error(problem);
};

// CONSOLE_ENABLED: on when unset or blank.
export const parseConsoleEnabled = (text: string | undefined): boolean => {
  const enabled = parseSwitch(text, true);
  if (enabled === undefined) throw new Error(SWITCH_PROBLEM);
  return enabled;
};
