import { fixtureBody } from "./fixture-body";
import { generateTestJWT } from "./jwt";

export interface Participant {
  user_id: string;
  role: string;
}

// Creates a channel over REST as its first participant.
export async function createChannel(
  httpUrl: string,
  participants: ReadonlyArray<Participant>,
): Promise<{ id: string }> {
  const response = await fetch(`${httpUrl}/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await generateTestJWT(participants[0]!.user_id)}`,
      "Content-Type": "application/json",
    },
    body: await fixtureBody({ type: "test", participants }),
  });
  return (await response.json()) as { id: string };
}
