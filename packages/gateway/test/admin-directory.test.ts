import { beforeAll, describe, expect, it } from "vitest";
import { adminPath } from "./helpers/admin-auth";
import { useConsoleFixture } from "./helpers/admin-console";

const fixture = useConsoleFixture();
const { call, ok } = fixture;

const ids = (items: ReadonlyArray<Record<string, any>>) =>
  items.map((item) => item["id"] as string);

// Every item of a list, page by page.
const allPages = async (
  caller: Parameters<typeof call>[0],
  path: string,
  limit: number,
) => {
  const items: Array<Record<string, any>> = [];
  let cursor: string | null = null;
  const separator = path.includes("?") ? "&" : "?";
  do {
    const page: {
      items: Array<Record<string, any>>;
      next_cursor: string | null;
    } = await ok(
      caller,
      "GET",
      `${path}${separator}limit=${limit}${cursor === null ? "" : `&cursor=${cursor}`}`,
    );
    expect(page.items.length).toBeLessThanOrEqual(limit);
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
};

beforeAll(async () => {
  await fixture.user("alpha", "ada", "Ada Lovelace");
  await fixture.user("alpha", "alan", "Turing");
  await fixture.user("alpha", "grace", "Admiral Hopper");
  await fixture.user("alpha", "under_score", null);
  await fixture.user("alpha", "underXscore", null);
  await fixture.user("beta", "ada-beta", "Ada of Beta");
  await fixture.pool.query(
    "UPDATE users SET status = 'disabled' WHERE application_id = 'alpha' AND id = 'alan'",
  );
});

describe("Users", () => {
  it("lists an Application's Users by id, filtered by prefix and status, page by page", async () => {
    const viewer = await fixture.operator([
      { application_id: "alpha", role: "viewer" },
    ]);
    const users = adminPath("alpha", "/users");
    expect(ids(await allPages(viewer, users, 2))).toEqual([
      "ada",
      "alan",
      "grace",
      "under_score",
      "underXscore",
    ]);
    const search = async (query: string) =>
      ids((await ok(viewer, "GET", `${users}?${query}`)).items);
    // A case-insensitive prefix of the id or of the nickname.
    expect(await search("q=AD")).toEqual(["ada", "grace"]);
    expect(await search("q=tur")).toEqual(["alan"]);
    expect(await search("q=a&status=active")).toEqual(["ada", "grace"]);
    expect(await search("status=disabled")).toEqual(["alan"]);
    // LIKE wildcards in the query are literal.
    expect(await search("q=under_")).toEqual(["under_score"]);
    expect(await search("q=%25")).toEqual([]);
    const first = (await ok(viewer, "GET", users)).items[0];
    expect(Object.keys(first).sort()).toEqual([
      "application_id",
      "created_at",
      "id",
      "metadata",
      "nickname",
      "profile_url",
      "rate_limit_multiplier",
      "status",
      "updated_at",
    ]);
  });

  it("opens one User, and answers 404 for another Application's", async () => {
    const key = await fixture.key("alpha", ["users.read"]);
    const ada = await call(key, "GET", adminPath("alpha", "/users/ada"));
    expect(ada.status).toBe(200);
    expect(ada.body).toMatchObject({
      application_id: "alpha",
      id: "ada",
      nickname: "Ada Lovelace",
      status: "active",
    });
    expect(
      (await call(key, "GET", adminPath("alpha", "/users/ada-beta"))).status,
    ).toBe(404);
  });

  it("lists a User's Sessions newest first without any token", async () => {
    const key = await fixture.key("alpha");
    const issued: string[] = [];
    for (let n = 0; n < 3; n++)
      issued.push(
        (
          await ok(
            key,
            "POST",
            adminPath("alpha", "/users/grace/session-tokens"),
            {},
          )
        ).session_id,
      );
    await ok(key, "DELETE", adminPath("alpha", `/sessions/${issued[0]}`));
    const sessions = await allPages(
      key,
      adminPath("alpha", "/users/grace/sessions"),
      2,
    );
    expect(ids(sessions)).toEqual([...issued].reverse());
    expect(Object.keys(sessions[0]!).sort()).toEqual([
      "application_id",
      "created_at",
      "expires_at",
      "id",
      "issued_by",
      "revoked_at",
      "user_id",
    ]);
    expect(sessions.at(-1)).toMatchObject({
      user_id: "grace",
      issued_by: `api_key:${key.id}`,
      revoked_at: expect.any(String),
    });
    expect(sessions[0]!["revoked_at"]).toBeNull();
  });

  it("answers 404 for the Sessions of an unknown User or another Application's", async () => {
    const alpha = await fixture.key("alpha");
    const beta = await fixture.key("beta");
    for (const [caller, path] of [
      [alpha, adminPath("alpha", "/users/nobody/sessions")],
      [beta, adminPath("beta", "/users/ada/sessions")],
    ] as const)
      expect(await call(caller, "GET", path), path).toEqual({
        status: 404,
        body: { error: "User not found" },
      });
  });

  it("needs users.read", async () => {
    const key = await fixture.key("alpha", ["channels.read"]);
    const stranger = await fixture.operator([
      { application_id: "beta", role: "manager" },
    ]);
    for (const path of ["/users", "/users/ada", "/users/ada/sessions"]) {
      expect((await call(key, "GET", adminPath("alpha", path))).status).toBe(
        403,
      );
      expect(
        (await call(stranger, "GET", adminPath("alpha", path))).status,
      ).toBe(403);
    }
  });

  it("refuses a keyset cursor it did not write", async () => {
    const key = await fixture.key("alpha");
    // A user id list's cursor is the id itself, so any id is a position.
    for (const path of ["/users/ada/sessions", "/channels", "/audit-events"])
      expect(
        (await call(key, "GET", adminPath("alpha", `${path}?cursor=bm9wZQ`)))
          .status,
        path,
      ).toBe(400);
  });
});

describe("Channels", () => {
  it("lists them by creation, filtered by type and status", async () => {
    const key = await fixture.key("alpha");
    const support = await fixture.channel("alpha", ["ada"], "support");
    const sales = await fixture.channel("alpha", ["ada"], "sales");
    const ended = await fixture.channel("alpha", ["ada"], "support");
    await fixture.channel("beta", ["ada-beta"], "support");
    await ok(key, "PATCH", adminPath("alpha", `/channels/${ended}`), {
      status: "ended",
    });
    const channels = adminPath("alpha", "/channels");
    expect(ids(await allPages(key, `${channels}?sort=created`, 1))).toEqual([
      ended,
      sales,
      support,
    ]);
    expect(
      ids(
        (await ok(key, "GET", `${channels}?sort=created&type=support`)).items,
      ),
    ).toEqual([ended, support]);
    expect(
      ids(
        (await ok(key, "GET", `${channels}?type=support&status=active`)).items,
      ),
    ).toEqual([support]);
    const one = await ok(key, "GET", adminPath("alpha", `/channels/${sales}`));
    expect(Object.keys(one).sort()).toEqual([
      "created_at",
      "id",
      "last_message_at",
      "metadata",
      "status",
      "type",
      "updated_at",
    ]);
    expect(one).toMatchObject({
      id: sales,
      type: "sales",
      status: "active",
      metadata: {},
      last_message_at: null,
    });
  });

  it("lists a Channel's current members with their admin flag", async () => {
    const key = await fixture.key("alpha");
    const channel = await fixture.channel("alpha", ["ada", "grace", "alan"]);
    await ok(
      key,
      "PUT",
      adminPath("alpha", `/channels/${channel}/admins/grace`),
    );
    await ok(
      key,
      "DELETE",
      adminPath("alpha", `/channels/${channel}/participants/alan`),
    );
    const members = await allPages(
      key,
      adminPath("alpha", `/channels/${channel}/participants`),
      1,
    );
    expect(members).toEqual([
      {
        user_id: "ada",
        role: "member",
        metadata: {},
        is_admin: false,
        joined_at: expect.any(String),
        left_at: null,
      },
      {
        user_id: "grace",
        role: "member",
        metadata: {},
        is_admin: true,
        joined_at: expect.any(String),
        left_at: null,
      },
    ]);
  });

  it("never shows another Application's Channel, and needs channels.read", async () => {
    const alphaKey = await fixture.key("alpha");
    const betaChannel = await fixture.channel("beta", ["ada-beta"]);
    for (const path of ["", "/participants"])
      expect(
        (
          await call(
            alphaKey,
            "GET",
            adminPath("alpha", `/channels/${betaChannel}${path}`),
          )
        ).status,
      ).toBe(404);
    const noGrant = await fixture.key("alpha", ["users.read"]);
    const stranger = await fixture.operator([
      { application_id: "beta", role: "viewer" },
    ]);
    const alphaChannel = await fixture.channel("alpha", ["ada"]);
    for (const path of [
      "/channels",
      `/channels/${alphaChannel}`,
      `/channels/${alphaChannel}/participants`,
    ])
      for (const caller of [noGrant, stranger])
        expect(
          (await call(caller, "GET", adminPath("alpha", path))).status,
          path,
        ).toBe(403);
  });
});

describe("Console write endpoints", () => {
  it("answer the shapes the Console reads", async () => {
    const moderator = await fixture.operator([
      { application_id: "alpha", role: "moderator" },
    ]);
    const channel = await fixture.channel("alpha", ["ada"]);
    const path = adminPath("alpha", `/channels/${channel}`);
    const added = await call(moderator, "POST", `${path}/participants`, {
      user_id: "grace",
      role: "agent",
    });
    expect(added).toEqual({ status: 201, body: { ok: true } });
    expect(await call(moderator, "PUT", `${path}/admins/grace`)).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(await call(moderator, "DELETE", `${path}/admins/grace`)).toEqual({
      status: 204,
      body: null,
    });
    expect(
      await call(moderator, "DELETE", `${path}/participants/grace`),
    ).toEqual({ status: 204, body: null });
    const updated = await call(moderator, "PATCH", path, {
      status: "archived",
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      id: channel,
      status: "archived",
      last_message_at: null,
    });
    const status = await call(
      moderator,
      "PATCH",
      adminPath("alpha", "/users/under_score"),
      { status: "disabled" },
    );
    expect(status.body).toMatchObject({
      id: "under_score",
      status: "disabled",
    });
    expect(
      await call(
        moderator,
        "POST",
        adminPath("alpha", "/users/under_score/session-tokens/revoke"),
        {},
      ),
    ).toEqual({ status: 200, body: { ok: true } });
  });
});
