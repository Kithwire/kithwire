/** Values a printed CI service log must never show. */
export function ciSecrets(environment, seed) {
  return [
    environment.S3_ACCESS_KEY,
    environment.S3_SECRET_KEY,
    environment.SESSION_SIGNING_KEYS,
    environment.CONSOLE_AUTH_SECRET,
    environment.KITHWIRE_API_KEY,
    ...signingKeyValues(environment.SESSION_SIGNING_KEYS),
    ...(seed?.users ?? []).map((user) => user.token),
    seed?.agent?.token,
  ].filter((secret) => typeof secret === "string" && secret !== "");
}

function signingKeyValues(configuration) {
  try {
    return Object.values(JSON.parse(configuration).keys);
  } catch {
    // Malformed configuration is still redacted as a whole by ciSecrets.
    return [];
  }
}
