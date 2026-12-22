import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createKithwireServer } from "../../server/src";
import { fullAccessKey } from "./helpers/admin-auth";
import { DATABASE_URL } from "./helpers/database";
import { useIdentityFixture } from "./helpers/identity-fixture";

const fixture = useIdentityFixture();
const { pool, admin, user, session, channel, client } = fixture;

describe("identity isolation between applications", () => {
  it("reuses seeded channel identities and preserves conversations on repeated setup", async () => {
    // Example scripts sit outside this gateway test project's rootDir.
    const { seedDemoChannels } = await import(
      new URL("../../../examples/scripts/src/demo-channels.ts", import.meta.url)
        .href
    );
    for (const id of ["alice", "bob", "agent-eve"]) await user("alpha", id);
    const request = async (method: string, path: string, body?: unknown) => {
      const response = await admin(
        method,
        "/admin/v1/applications/alpha" + path,
        body,
      );
      expect(response.ok).toBe(true);
      return response.status === 204
        ? {}
        : ((await response.json()) as Record<string, unknown>);
    };
    // The seed provisions through @kithwire/server, as the example backend does.
    const kithwire = createKithwireServer({
      baseUrl: fixture.gateway.httpUrl,
      apiKey: await fullAccessKey("alpha"),
      applicationId: "alpha",
    });
    const unrelated = await request("POST", "/channels", {
      type: "direct",
      metadata: { name: "Alice & Bob", kithwire_demo_seed: "direct" },
      participants: [{ user_id: "alice", role: "member" }],
    });
    const first: { id: string; name: string; type: string }[] =
      await seedDemoChannels(DATABASE_URL, "alpha", kithwire);
    const saved = await pool.query(
      "INSERT INTO messages(channel_id,sender_id,client_msg_id,content) VALUES ($1,'alice',$2,'preserved demo conversation') RETURNING id",
      [first[0]!.id, randomUUID()],
    );
    const secondRun = await seedDemoChannels(DATABASE_URL, "alpha", kithwire);
    expect(secondRun).toEqual(first);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS total FROM kithwire_demo_channels WHERE application_id='alpha'",
        )
      ).rows[0].total,
    ).toBe(2);
    expect(
      (
        await pool.query(
          "SELECT user_id,is_admin FROM channel_participants WHERE channel_id=$1",
          [unrelated["id"]],
        )
      ).rows,
    ).toEqual([{ user_id: "alice", is_admin: false }]);
    // Upgrade only the channel identity explicitly recorded by an earlier seed.
    await pool.query("DELETE FROM kithwire_demo_channels WHERE channel_id=$1", [
      first[0]!.id,
    ]);
    expect(
      await seedDemoChannels(DATABASE_URL, "alpha", kithwire, [first[0]!.id]),
    ).toEqual(first);
    await pool.query("UPDATE channels SET status='ended' WHERE id=$1", [
      first[0]!.id,
    ]);
    const replacement: { id: string }[] = await seedDemoChannels(
      DATABASE_URL,
      "alpha",
      kithwire,
    );
    expect(replacement[0]!.id).not.toBe(first[0]!.id);
    expect(replacement[1]!.id).toBe(first[1]!.id);
    const concurrent = await Promise.all([
      seedDemoChannels(DATABASE_URL, "alpha", kithwire),
      seedDemoChannels(DATABASE_URL, "alpha", kithwire),
    ]);
    expect(concurrent[0]).toEqual(concurrent[1]);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS total FROM kithwire_demo_channels p JOIN channels c ON c.id=p.channel_id WHERE p.application_id='alpha' AND c.status='active'",
        )
      ).rows[0].total,
    ).toBe(2);
    expect(
      (
        await pool.query(
          "SELECT channel_id,content FROM messages WHERE id=$1",
          [saved.rows[0].id],
        )
      ).rows[0],
    ).toEqual({
      channel_id: first[0]!.id,
      content: "preserved demo conversation",
    });
  });

  it("enforces app boundaries, profile isolation, status, policy, ownership and message/channel binding", async () => {
    for (const app of ["alpha", "beta"]) {
      await user(app, "same");
      await user(app, "other");
    }
    const a = await session("alpha", "same"),
      b = await session("beta", "same"),
      other = await session("alpha", "other");
    const ca = await channel("alpha", ["same", "other"]),
      cb = await channel("beta", ["same"]);
    expect((await client(b.token, "GET", `/channels/${ca}`)).status).toBe(404);
    expect(
      (
        await client(a.token, "POST", "/channels", {
          type: "x",
          participants: [{ user_id: "same", role: "admin" }],
        })
      ).status,
    ).toBe(403);
    const details = await client(a.token, "GET", `/channels/${ca}`);
    expect(
      ((await details.json()) as { my_capabilities: string[] }).my_capabilities,
    ).not.toContain("message.delete_any");
    const posted = await client(a.token, "POST", `/channels/${ca}/messages`, {
      type: "text",
      content: "one",
      client_msg_id: randomUUID(),
    });
    expect(posted.status).toBe(201);
    const m = (await posted.json()) as { id: number };
    expect(
      (
        await client(other.token, "PATCH", `/channels/${ca}/messages/${m.id}`, {
          content: "stolen",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await client(a.token, "PATCH", `/channels/${cb}/messages/${m.id}`, {
          content: "cross",
        })
      ).status,
    ).toBe(404);
    const another = await channel("alpha", ["same"]);
    expect(
      (await client(a.token, "DELETE", `/channels/${another}/messages/${m.id}`))
        .status,
    ).toBe(404);
    expect(
      (
        await client(a.token, "POST", `/channels/${another}/messages`, {
          type: "text",
          content: "bad parent",
          client_msg_id: randomUUID(),
          parent_id: m.id,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await client(a.token, "POST", `/channels/${another}/read`, {
          last_read_msg_id: m.id,
        })
      ).status,
    ).toBe(400);
    await admin(
      "PUT",
      `/admin/v1/applications/alpha/channels/${ca}/admins/other`,
    );
    expect(
      (await client(other.token, "DELETE", `/channels/${ca}/messages/${m.id}`))
        .status,
    ).toBe(204);
    await admin("PATCH", `/admin/v1/applications/alpha/channels/${ca}`, {
      status: "ended",
    });
    expect(
      (
        await client(a.token, "POST", `/channels/${ca}/messages`, {
          type: "text",
          content: "ended",
          client_msg_id: randomUUID(),
        })
      ).status,
    ).toBe(403);
    expect((await client(a.token, "GET", `/channels/${ca}`)).status).toBe(200);
  });

  it("binds real object-storage attachments to their application and channel", async () => {
    await admin("PUT", "/admin/v1/applications/alpha/policy", {
      preset: "server_managed",
    });
    await user("alpha", "files");
    const s = await session("alpha", "files"),
      source = await channel("alpha", ["files"]),
      target = await channel("alpha", ["files"]);
    const presign = await client(
      s.token,
      "POST",
      `/channels/${source}/uploads`,
      { file_name: "bound.pdf", mime_type: "application/pdf", file_size: 5 },
    );
    expect(presign.status).toBe(201);
    const uploaded = (await presign.json()) as {
      upload_url: string;
      storage_key: string;
    };
    expect(
      (
        await fetch(uploaded.upload_url, {
          method: "PUT",
          headers: { "Content-Type": "application/pdf" },
          body: "hello",
        })
      ).status,
    ).toBe(200);
    const attachment = {
      file_name: "bound.pdf",
      mime_type: "application/pdf",
      file_size: 5,
      storage_key: uploaded.storage_key,
    };
    expect(
      (
        await client(s.token, "POST", `/channels/${target}/messages`, {
          type: "file",
          content: "cross",
          client_msg_id: randomUUID(),
          attachments: [attachment],
        })
      ).status,
    ).toBe(400);
    const posted = await client(
      s.token,
      "POST",
      `/channels/${source}/messages`,
      {
        type: "file",
        content: "allowed",
        client_msg_id: randomUUID(),
        attachments: [attachment],
      },
    );
    expect(posted.status).toBe(201);
    const message = (await posted.json()) as {
      attachments: { url: string }[];
    };
    expect(await (await fetch(message.attachments[0]!.url)).text()).toBe(
      "hello",
    );
  });
});
