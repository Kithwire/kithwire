import { useUserNames } from "../hooks/useUserNames";
import { useLocalization } from "../localization/provider";

/**
 * Who is typing, by name. A user without a known name is counted, never
 * shown by id (`strings.TYPING_INDICATOR`).
 */
export function TypingIndicatorBubble({ userIds }: { userIds: string[] }) {
  const strings = useLocalization();
  const nameOf = useUserNames();
  if (userIds.length === 0) return null;
  const names = userIds
    .map((userId) => nameOf(userId))
    .filter((name): name is string => name !== undefined);
  return (
    <div
      data-testid="typing-indicator"
      role="status"
      className={"kithwire-typing-indicator-bubble-1"}
    >
      {strings.TYPING_INDICATOR(names, userIds.length)}
    </div>
  );
}
