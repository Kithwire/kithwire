// RFC 4122 UUID string — any version, lower or upper case.
// Used by both the gateway (to reject non-UUID client_msg_id upfront
// before Postgres's uuid column throws 22P02) and by SDK consumers that
// want to pre-validate before sending.
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
