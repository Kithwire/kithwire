import { describe, expect, it } from "vitest";
import {
  LEGACY_USER_IDS,
  useLegacySchemaGateway,
} from "./helpers/legacy-schema";

const legacy = useLegacySchemaGateway();
const { admin, inSchema } = legacy;

describe("legacy user identities", () => {
  it("accepts equivalent user path escapes while retaining the existing legacy boundary", async () => {
    for (const segment of [
      "new%40example.com",
      "%6eew%2Blower",
      "new%3Acolon",
    ]) {
      const path = `/admin/v1/applications/default/users/${segment}`;
      const response = await admin("PUT", path, {});
      expect(response.status, await response.clone().text()).toBe(200);
      expect(((await response.json()) as { id: string }).id).toBe(
        decodeURIComponent(segment),
      );
    }
    for (const segment of [
      "o%27brien",
      "legacy%21%2A%28user%29",
      "reader%25legacy",
      "user%2f42",
    ]) {
      const path = `/admin/v1/applications/default/users/${segment}`;
      const response = await admin("PUT", path, {
        nickname: "Strict RFC3986 admin",
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(((await response.json()) as { id: string }).id).toBe(
        decodeURIComponent(segment),
      );
    }
    for (const segment of [
      "new%27invalid",
      "new%2Finvalid",
      "new%00invalid",
      "new%252Finvalid",
      "new%ZZinvalid",
    ]) {
      const response = await admin(
        "PUT",
        `/admin/v1/applications/default/users/${segment}`,
        {},
      );
      expect(response.status, segment).toBe(
        segment.includes("%ZZ") ? 404 : 400,
      );
    }
  });

  it("manages migrated slash, percent, space and Unicode identities without enabling invalid new IDs", async () => {
    for (const id of LEGACY_USER_IDS) {
      const path = `/admin/v1/applications/default/users/${encodeURIComponent(id)}`;
      const updated = await admin("PUT", path, {
        nickname: "Migrated user",
        metadata: { external: true },
      });
      expect(updated.status, await updated.clone().text()).toBe(200);
      expect(((await updated.json()) as { id: string }).id).toBe(id);
      const issued = await admin("POST", `${path}/session-tokens`, {});
      expect(issued.status, await issued.clone().text()).toBe(200);
      const session = (await issued.json()) as { token: string };
      expect(
        (
          await fetch(legacy.gateway.httpUrl + "/session", {
            headers: { Authorization: `Bearer ${session.token}` },
          })
        ).status,
      ).toBe(200);
      expect((await admin("PATCH", path, { status: "disabled" })).status).toBe(
        200,
      );
      expect(
        (
          await fetch(legacy.gateway.httpUrl + "/session", {
            headers: { Authorization: `Bearer ${session.token}` },
          })
        ).status,
      ).toBe(401);
      expect((await admin("POST", `${path}/session-tokens`, {})).status).toBe(
        403,
      );
      expect((await admin("PATCH", path, { status: "active" })).status).toBe(
        200,
      );
      const created = await admin(
        "POST",
        "/admin/v1/applications/default/channels",
        { type: "legacy", participants: [{ user_id: id, role: "admin" }] },
      );
      expect(created.status).toBe(201);
      const channel = (await created.json()) as { id: string };
      const member = `/admin/v1/applications/default/channels/${channel.id}`;
      expect(
        (await admin("PUT", `${member}/admins/${encodeURIComponent(id)}`))
          .status,
      ).toBe(200);
      expect(
        (await admin("DELETE", `${member}/admins/${encodeURIComponent(id)}`))
          .status,
      ).toBe(204);
      expect(
        (
          await admin(
            "DELETE",
            `${member}/participants/${encodeURIComponent(id)}`,
          )
        ).status,
      ).toBe(204);
    }
    for (const invalid of [
      "new/invalid",
      "新用户",
      "new with spaces",
      "new%invalid",
    ]) {
      expect(
        (
          await admin(
            "PUT",
            `/admin/v1/applications/default/users/${encodeURIComponent(invalid)}`,
            {},
          )
        ).status,
      ).toBe(400);
      await inSchema(async (client) => {
        await expect(
          client.query(
            "INSERT INTO users(application_id,id) VALUES ('default',$1)",
            [invalid],
          ),
        ).rejects.toMatchObject({ code: "23514" });
      });
    }
    expect(
      (await admin("PUT", "/admin/v1/applications/%64efault/users/valid", {}))
        .status,
    ).toBe(400);
    await inSchema(async (client) => {
      await expect(
        client.query(
          "UPDATE users SET id='another/invalid' WHERE application_id='default' AND id=$1",
          [LEGACY_USER_IDS[0]],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      expect(
        (
          await client.query(
            "SELECT user_id,is_admin FROM channel_participants WHERE user_id = ANY($1) AND left_at IS NULL",
            [LEGACY_USER_IDS],
          )
        ).rows,
      ).toEqual(
        expect.arrayContaining(
          LEGACY_USER_IDS.map((user_id) => ({ user_id, is_admin: false })),
        ),
      );
    });
  });
});
