// The identifier contracts of the gateway design. Postgres enforces the same application
// and new-user patterns (sql/006_applications_and_sessions.sql). The "u" flag
// lets openapi.json carry them (Schema.isPattern exports only unicode ones).

// Application ids: lowercase, digits and dashes, at most 64 characters.
export const APPLICATION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;

// New user ids. Grandfathered ids outside this pattern may still be managed.
export const USER_ID = /^[A-Za-z0-9._~@:+-]{1,128}$/u;

// Channel and session ids, which Postgres generates with gen_random_uuid().
export const UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

// The address form Better Auth's sign-in accepts (zod's email pattern), so
// the owner it creates can sign in.
export const OPERATOR_EMAIL =
  /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/u;

export const isApplicationId = (value: string): boolean =>
  APPLICATION_ID.test(value);
export const isUserId = (value: string): boolean => USER_ID.test(value);
export const isUuid = (value: string): boolean => UUID.test(value);
