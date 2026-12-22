import { describe, expect, it } from "vitest";
import { useLegacySchemaGateway } from "./helpers/legacy-schema";

// A private schema: the suite adds a trigger to channel_participants.
const legacy = useLegacySchemaGateway();
const { admin, inSchema, pool } = legacy;

describe("client channel creation", () => {
  it("commits creator admin authority with the channel, emits only joined notifications and rolls back failed participant creation", async () => {
    for (const id of ["atomic-creator", "atomic-peer", "atomic-failure"]) {
      expect(
        (await admin("PUT", `/admin/v1/applications/default/users/${id}`, {}))
          .status,
      ).toBe(200);
    }
    expect(
      (
        await admin("PUT", "/admin/v1/applications/default/policy", {
          preset: "collaborative",
        })
      ).status,
    ).toBe(200);
    const issued = await admin(
      "POST",
      "/admin/v1/applications/default/users/atomic-creator/session-tokens",
      {},
    );
    const session = (await issued.json()) as { token: string };
    const listener = await pool.connect();
    const notices: { channel_id: string; user_id: string; action: string }[] =
      [];
    try {
      await listener.query("LISTEN kithwire_membership");
      listener.on("notification", (notice) => {
        if (notice.channel === "kithwire_membership" && notice.payload)
          notices.push(JSON.parse(notice.payload));
      });
      await inSchema(async (client) => {
        await client.query(`CREATE TABLE creator_at_insert (channel_id UUID, user_id TEXT, is_admin BOOLEAN);
          CREATE FUNCTION observe_creator_insert() RETURNS TRIGGER AS $$ BEGIN
            IF NEW.user_id='atomic-failure' THEN RAISE EXCEPTION 'fixture participant rejected'; END IF;
            INSERT INTO creator_at_insert VALUES (NEW.channel_id,NEW.user_id,NEW.is_admin); RETURN NEW;
          END; $$ LANGUAGE plpgsql;
          CREATE TRIGGER observe_creator_insert AFTER INSERT ON channel_participants FOR EACH ROW EXECUTE FUNCTION observe_creator_insert()`);
      });
      const create = (userId: string) =>
        fetch(legacy.gateway.httpUrl + "/channels", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            type: "atomic",
            participants: [
              { user_id: "atomic-creator", role: "member" },
              { user_id: userId, role: "admin" },
            ],
          }),
        });
      const response = await create("atomic-peer");
      expect(response.status, await response.clone().text()).toBe(201);
      const channel = (await response.json()) as {
        id: string;
        my_capabilities: string[];
      };
      expect(channel.my_capabilities).toContain("message.delete_any");
      await inSchema(async (client) => {
        expect(
          (
            await client.query(
              "SELECT user_id,is_admin FROM creator_at_insert WHERE channel_id=$1 ORDER BY user_id",
              [channel.id],
            )
          ).rows,
        ).toEqual([
          { user_id: "atomic-creator", is_admin: true },
          { user_id: "atomic-peer", is_admin: false },
        ]);
      });
      // This barrier commits after creation, so the observer receives all
      // earlier membership notifications before the barrier notification.
      const barrier = new Promise<void>((resolve) => {
        const receive = (notice: { channel: string }) => {
          if (notice.channel !== "kithwire_barrier") return;
          listener.off("notification", receive);
          resolve();
        };
        listener.on("notification", receive);
      });
      await listener.query("LISTEN kithwire_barrier");
      await listener.query("SELECT pg_notify('kithwire_barrier','done')");
      await barrier;
      expect(
        notices.filter((notice) => notice.channel_id === channel.id),
      ).toEqual(
        expect.arrayContaining(
          [
            {
              channel_id: channel.id,
              user_id: "atomic-creator",
              action: "joined",
            },
            {
              channel_id: channel.id,
              user_id: "atomic-peer",
              action: "joined",
            },
          ].map((notice) => expect.objectContaining(notice)),
        ),
      );
      expect(
        notices.filter((notice) => notice.channel_id === channel.id),
      ).toHaveLength(2);
      const before = await inSchema(
        async (client) =>
          (
            await client.query(
              "SELECT count(*)::int AS count FROM channels WHERE type='atomic'",
            )
          ).rows[0].count,
      );
      expect((await create("atomic-failure")).status).toBe(500);
      expect(
        await inSchema(
          async (client) =>
            (
              await client.query(
                "SELECT count(*)::int AS count FROM channels WHERE type='atomic'",
              )
            ).rows[0].count,
        ),
      ).toBe(before);
      expect(
        await inSchema(
          async (client) =>
            (
              await client.query(
                "SELECT count(*)::int AS count FROM creator_at_insert WHERE user_id='atomic-failure'",
              )
            ).rows[0].count,
        ),
      ).toBe(0);
    } finally {
      await listener.query("UNLISTEN *");
      listener.release();
    }
  });
});
