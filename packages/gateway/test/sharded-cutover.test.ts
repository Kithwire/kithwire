import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { messageTopic } from "../src/fanout/notify-topics";
import { createFixturePool } from "./helpers/database";

it("cuts an existing dev outbox over to shard topics atomically", async () => {
  const pool = createFixturePool();
  const client = await pool.connect();
  const schema = `cutover_${randomUUID().replaceAll("-", "")}`;
  const directory = new URL("../sql/", import.meta.url);
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET LOCAL search_path TO ${schema}`);
    const files = (await readdir(directory))
      .filter((file) => file.endsWith(".sql"))
      .sort();
    const cutover = files.findIndex((file) => file.startsWith("012_"));
    expect(cutover).toBeGreaterThan(0);
    for (const file of files.slice(0, cutover))
      await client.query(await readFile(new URL(file, directory), "utf8"));
    const channel = randomUUID();
    await client.query(
      "INSERT INTO channels(id,application_id,type) VALUES ($1,'default','cutover')",
      [channel],
    );
    await client.query(
      "INSERT INTO messages(channel_id,sender_id,content,client_msg_id) VALUES ($1,'sender','pending',gen_random_uuid())",
      [channel],
    );
    expect(
      (await client.query("SELECT topic FROM message_outbox")).rows,
    ).toEqual([{ topic: `msg_${channel}` }]);
    await client.query(
      await readFile(new URL(files[cutover]!, directory), "utf8"),
    );
    expect(
      (await client.query("SELECT topic FROM message_outbox")).rows,
    ).toEqual([{ topic: messageTopic(channel) }]);
    await client.query("UPDATE messages SET content='edited'");
    expect(
      (await client.query("SELECT topic FROM message_outbox ORDER BY id")).rows,
    ).toEqual([
      { topic: messageTopic(channel) },
      { topic: messageTopic(channel) },
    ]);
    // Migration 011's watermark is the only outbox delete trigger.
    const triggers = await client.query(
      "SELECT tgname FROM pg_trigger WHERE tgrelid='message_outbox'::regclass AND NOT tgisinternal ORDER BY tgname",
    );
    expect(triggers.rows).toEqual([
      { tgname: "trg_message_dispatch_watermark" },
    ]);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
