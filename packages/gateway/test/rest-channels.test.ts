import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";

let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
});

const request = async (
  userId: string,
  method: string,
  path: string,
  body?: unknown,
) =>
  fetch(`${gateway.httpUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await generateTestJWT(userId)}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const memberIds = (body: unknown) =>
  (body as { participants: Array<{ user_id: string }> }).participants
    .map((participant) => participant.user_id)
    .sort();

describe("REST channel updates", () => {
  it("answer with the channel's participants", async () => {
    const channel = await createChannel(gateway.httpUrl, [
      { user_id: "patch-a", role: "member" },
      { user_id: "patch-b", role: "member" },
    ]);

    const updated = await request(
      "patch-a",
      "PATCH",
      `/channels/${channel.id}`,
      {
        metadata: { topic: "renamed" },
      },
    );

    expect(updated.status).toBe(200);
    const body = (await updated.json()) as { metadata: unknown };
    expect(body.metadata).toEqual({ topic: "renamed" });
    expect(memberIds(body)).toEqual(["patch-a", "patch-b"]);
  });
});
