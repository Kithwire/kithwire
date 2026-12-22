import { isUserId } from "../../src/auth/identifiers";
import { provisionUsers } from "./jwt";
// Provision real Kithwire identities before legacy collaborative REST fixtures create memberships.
export async function fixtureBody(payload: unknown): Promise<string> {
  if (payload && typeof payload === "object") {
    const p = payload as { participants?: unknown; user_id?: unknown };
    const members = Array.isArray(p.participants)
      ? p.participants.map((m) => m?.user_id)
      : [p.user_id];
    await provisionUsers(
      members.filter(
        (id): id is string => typeof id === "string" && isUserId(id),
      ),
    );
  }
  return JSON.stringify(payload);
}
