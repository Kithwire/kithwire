import { useLocalization } from "../localization/provider";

export function UnreadCount({
  count,
  onClick,
}: {
  count: number;
  onClick: () => void;
}) {
  const strings = useLocalization();
  if (count <= 0) return null;
  return (
    <button
      type="button"
      data-testid="unread-count"
      aria-label={strings.NEW_MESSAGES(count)}
      className={"kithwire-unread-count-1"}
      onClick={onClick}
    >
      {strings.NEW_MESSAGES(count)}
    </button>
  );
}
