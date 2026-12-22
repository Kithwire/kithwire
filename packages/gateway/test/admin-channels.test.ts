import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { provisionUsers } from "./helpers/jwt";
import { adminFetch } from "./helpers/admin-auth";

let gateway: TestGateway;
const base = "/admin/v1/applications/default/channels";

beforeAll(async () => {
  await resetDatabase();
  await provisionUsers(["svc-a", "svc-b"]);
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
});

const call = (method: string, path: string, body?: unknown) =>
  adminFetch(gateway.httpUrl, method, path, body);

const unknownParticipant = {
  error: "Participant is unknown in this application",
};

describe("Admin API channel routes", () => {
  it("refuse an unknown participant as clients' routes do, with 400", async () => {
    const created = await call("POST", base, {
      type: "support",
      participants: [{ user_id: "svc-nobody", role: "member" }],
    });
    expect(created.status).toBe(400);
    expect(await created.json()).toEqual(unknownParticipant);

    const channel = await call("POST", base, {
      type: "support",
      participants: [{ user_id: "svc-a", role: "member" }],
    });
    const { id } = (await channel.json()) as { id: string };
    const added = await call("POST", `${base}/${id}/participants`, {
      user_id: "svc-nobody",
      role: "member",
    });
    expect(added.status).toBe(400);
    expect(await added.json()).toEqual(unknownParticipant);
  });

  it("answer a channel update with its participants", async () => {
    const channel = await call("POST", base, {
      type: "support",
      participants: [
        { user_id: "svc-a", role: "member" },
        { user_id: "svc-b", role: "agent" },
      ],
    });
    const { id } = (await channel.json()) as { id: string };

    const updated = await call("PATCH", `${base}/${id}`, { status: "ended" });

    expect(updated.status).toBe(200);
    const body = (await updated.json()) as {
      status: string;
      participants: Array<{ user_id: string }>;
    };
    expect(body.status).toBe("ended");
    expect(body.participants.map((p) => p.user_id).sort()).toEqual([
      "svc-a",
      "svc-b",
    ]);
  });
});
