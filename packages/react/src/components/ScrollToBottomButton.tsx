import { useLocalization } from "../localization/provider";

export function ScrollToBottomButton({
  visible,
  onClick,
}: {
  visible: boolean;
  onClick: () => void;
}) {
  const strings = useLocalization();
  if (!visible) return null;
  return (
    <button
      type="button"
      data-testid="scroll-to-bottom"
      aria-label={strings.SCROLL_TO_LATEST}
      className={"kithwire-scroll-to-bottom-button-1"}
      onClick={onClick}
    >
      ↓
    </button>
  );
}
