import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, it } from "vitest";
import { PostgresProbe } from "../metrics/postgres-probe";

const databaseUrl = process.env["TEST_DATABASE_URL"];
it.skipIf(!databaseUrl)(
  "records real wait events, blocking lock tags and blocker PIDs",
  async () => {
    const holder = new pg.Client({ connectionString: databaseUrl });
    const waiter = new pg.Client({ connectionString: databaseUrl });
    const probe = await PostgresProbe.connect(databaseUrl!);
    const table = `probe_${randomUUID().replaceAll("-", "")}`;
    await holder.connect();
    await waiter.connect();
    try {
      await holder.query(`CREATE TABLE ${table}(id int)`);
      const relation = (
        await holder.query("SELECT $1::regclass::oid AS oid", [table])
      ).rows[0].oid;
      const pid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0]
        .pid;
      await holder.query("BEGIN");
      await holder.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      const blocked = waiter.query(`SELECT * FROM ${table}`);
      await expect
        .poll(async () => (await probe.waits()).events["Lock:relation"])
        .toBeGreaterThanOrEqual(1);
      const sample = await probe.waits();
      const lock = sample.locks.find((entry) =>
        entry.tag.includes(`:${relation}`),
      );
      expect(lock).toMatchObject({
        mode: "AccessShareLock",
        waiting: 1,
        blockers: [pid],
      });
      await holder.query("ROLLBACK");
      await blocked;
    } finally {
      await holder.query("ROLLBACK");
      await holder.query(`DROP TABLE IF EXISTS ${table}`);
      await Promise.all([holder.end(), waiter.end(), probe.end()]);
    }
  },
);
