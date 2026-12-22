/** A button offered by an action card: `metadata.actions[]` entries. */
export interface CardActionOption {
  id: string;
  label: string;
}

function isCardActionOption(value: unknown): value is CardActionOption {
  if (typeof value !== "object" || value === null) return false;
  const option = value as Record<string, unknown>;
  return (
    typeof option["id"] === "string" && typeof option["label"] === "string"
  );
}

/**
 * The well-formed options of an action card, in order; the first is primary.
 * An id names the answer recorded, so a repeated id offers only its first
 * option.
 */
export function parseActionOptions(
  metadata: Record<string, unknown>,
): CardActionOption[] {
  const actions = metadata["actions"];
  if (!Array.isArray(actions)) return [];
  const seen = new Set<string>();
  return actions.filter((action): action is CardActionOption => {
    if (!isCardActionOption(action) || seen.has(action.id)) return false;
    seen.add(action.id);
    return true;
  });
}
