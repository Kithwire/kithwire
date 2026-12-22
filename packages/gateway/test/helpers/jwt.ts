import { randomBytes, randomUUID } from "node:crypto";
import { issueSessionToken } from "../../src/auth/keys";
import { getSharedFixturePool } from "./database";
// Made for this run: no accepted signing key is committed
// (committed-secrets.test.ts).
export const TEST_SIGNING_KEYS = {
  active: "test",
  keys: { test: randomBytes(32).toString("hex") },
};
export async function provisionUsers(
  userIds: ReadonlyArray<string>,
  applicationId = "default",
): Promise<void> {
  if (userIds.length === 0) return;
  await getSharedFixturePool().query(
    "INSERT INTO users (application_id,id,nickname) SELECT $1, uid, uid FROM unnest($2::text[]) AS uid ON CONFLICT DO NOTHING",
    [applicationId, [...userIds]],
  );
}
export async function generateTestJWT(
  userId: string,
  applicationId = "default",
  expiresAt = Math.floor(Date.now() / 1000) * 1000 + 3600000,
): Promise<string> {
  const principal = {
    userId,
    applicationId,
    sessionId: randomUUID(),
    expiresAt,
  };
  const pool = getSharedFixturePool();
  await pool.query(
    "INSERT INTO users (application_id,id,nickname) VALUES ($1,$2::text,$2::text) ON CONFLICT DO NOTHING",
    [applicationId, userId],
  );
  await pool.query(
    "INSERT INTO sessions (id,application_id,user_id,issued_by,expires_at) VALUES ($1,$2,$3,'test',$4)",
    [principal.sessionId, applicationId, userId, new Date(expiresAt)],
  );
  return issueSessionToken(
    principal,
    TEST_SIGNING_KEYS,
    Math.floor(Date.now() / 1000),
  );
}
