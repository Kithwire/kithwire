import { randomUUID } from "node:crypto";

/**
 * Message ids are one BIGSERIAL, so every message of a run that starts after
 * this probe is stored has a larger id: the floor a sync may start from
 * without replaying history. The probe has no load tag, so receivers skip it.
 */
export async function probeFloorId(
  httpUrl: string,
  token: string,
  channelId: string,
): Promise<number> {
  const response = await fetch(`${httpUrl}/channels/${channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "text",
      content: "load probe",
      client_msg_id: randomUUID(),
    }),
  });
  if (!response.ok)
    throw new Error(
      `Probe message: ${response.status} ${await response.text()}`,
    );
  const id = Number(((await response.json()) as { id: unknown }).id);
  if (!Number.isSafeInteger(id)) throw new Error("Probe message has no id");
  return id;
}
