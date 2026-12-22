import { DEMO_PEOPLE, type DemoChannel } from "@kithwire/example-shared";
import type { NewParticipant, KithwireServer } from "@kithwire/server";
import pg from "pg";

const DEMO_CHANNELS = [
  { type: "direct", name: "Alice & Bob" },
  { type: "group", name: "Demo Group" },
] as const;

const PARTICIPANTS: NewParticipant[] = DEMO_PEOPLE.map((person) => ({
  userId: person.id,
  role: person.isAgent ? "agent" : "member",
  metadata: person.isAgent ? { agent: true } : {},
}));

/** Backend-owned seed bookkeeping; identity/channel provisioning uses API key grants. */
export async function seedDemoChannels(
  databaseUrl: string,
  applicationId: string,
  kithwire: KithwireServer,
  previousIds: readonly string[] = [],
) {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  let connection: pg.PoolClient | undefined;
  const channels: DemoChannel[] = [];
  try {
    connection = await pool.connect();
    await connection.query("SELECT pg_advisory_lock(70785702)");
    await connection.query(`CREATE TABLE IF NOT EXISTS kithwire_demo_channels (
      application_id VARCHAR(64) NOT NULL,
      kind TEXT NOT NULL,
      channel_id UUID NOT NULL,
      PRIMARY KEY(application_id,kind),
      FOREIGN KEY(channel_id,application_id) REFERENCES channels(id,application_id) ON DELETE CASCADE
    )`);
    for (const { type, name } of DEMO_CHANNELS) {
      const existing = await connection.query<{ id: string }>(
        `SELECT c.id FROM channels c
         WHERE c.application_id = $1 AND c.type = $2 AND c.status = 'active'
           AND (c.id IN (SELECT channel_id FROM kithwire_demo_channels WHERE application_id=$1 AND kind=$2)
                OR c.id = ANY($3::uuid[]))
         ORDER BY (c.id IN (SELECT channel_id FROM kithwire_demo_channels WHERE application_id=$1 AND kind=$2)) DESC,
                  c.created_at,c.id LIMIT 1`,
        [applicationId, type, previousIds],
      );
      let id = existing.rows[0]?.id;
      if (!id) {
        const created = await kithwire.channels.create({
          type,
          metadata: { name },
          participants: PARTICIPANTS,
        });
        id = created.id;
      } else {
        for (const participant of PARTICIPANTS)
          await kithwire.channels.participants.add(id, participant);
      }
      await connection.query(
        "INSERT INTO kithwire_demo_channels(application_id,kind,channel_id) VALUES ($1,$2,$3) ON CONFLICT(application_id,kind) DO UPDATE SET channel_id=EXCLUDED.channel_id",
        [applicationId, type, id],
      );
      await kithwire.channels.admins.assign(id, "alice");
      channels.push({ id, name, type });
    }
    return channels;
  } finally {
    connection?.release();
    await pool.end();
  }
}
