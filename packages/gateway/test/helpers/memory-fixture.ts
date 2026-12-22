import { randomUUID } from "node:crypto";
import { issueSessionToken } from "../../src/auth/keys";
import { createFixturePool } from "./database";
import { TEST_SIGNING_KEYS } from "./jwt";

export async function seedMemoryPairs(count: number): Promise<string[]> {
  const users = Array.from({ length: count }, (_, i) => `memory-${i}`);
  const sessions = users.map(() => randomUUID());
  const channels = Array.from({ length: Math.ceil(count / 2) }, () =>
    randomUUID(),
  );
  const expiresAt = Math.floor(Date.now() / 1000) * 1000 + 3600_000;
  const pool = createFixturePool();
  try {
    await pool.query(
      "INSERT INTO users (application_id,id) SELECT 'default', id FROM unnest($1::text[]) AS id",
      [users],
    );
    await pool.query(
      "INSERT INTO sessions (id,application_id,user_id,issued_by,expires_at) SELECT id::uuid,'default',u,'test',$3 FROM unnest($1::text[],$2::text[]) AS s(id,u)",
      [sessions, users, new Date(expiresAt)],
    );
    await pool.query(
      "INSERT INTO channels (id,application_id,type) SELECT id::uuid,'default','pair' FROM unnest($1::text[]) AS id",
      [channels],
    );
    await pool.query(
      "INSERT INTO channel_participants (channel_id,application_id,user_id,role) SELECT c::uuid,'default',u,'member' FROM unnest($1::text[],$2::text[]) AS p(c,u)",
      [users.map((_, i) => channels[Math.floor(i / 2)]), users],
    );
    return users.map((userId, i) =>
      issueSessionToken(
        {
          applicationId: "default",
          userId,
          sessionId: sessions[i]!,
          expiresAt,
        },
        TEST_SIGNING_KEYS,
        Math.floor(Date.now() / 1000),
      ),
    );
  } finally {
    await pool.end();
  }
}
