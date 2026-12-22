/** A thrown value as an Error, keeping Errors as they are. */
export function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}
