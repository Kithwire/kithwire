/** The demo identities `pnpm seed` provisions and the example session backend serves. */
export const DEMO_AGENT_ID = "agent-eve";

export const DEMO_PEOPLE = [
  { id: "alice", displayName: "Alice", isAgent: false },
  { id: "bob", displayName: "Bob", isAgent: false },
  { id: DEMO_AGENT_ID, displayName: "Eve", isAgent: true },
] as const;

export type DemoPersonId = (typeof DEMO_PEOPLE)[number]["id"];

export function isDemoPersonId(value: unknown): value is DemoPersonId {
  return DEMO_PEOPLE.some((person) => person.id === value);
}
