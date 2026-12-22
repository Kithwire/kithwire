import { useLocalization } from "../localization/provider";
import type React from "react";

export function PlaceholderEmpty() {
  const strings = useLocalization();
  return (
    <div data-testid="placeholder-empty" className={"kithwire-place-holder-1"}>
      {strings.NO_MESSAGES}
    </div>
  );
}
export function PlaceholderLoading() {
  const strings = useLocalization();
  return (
    <div
      data-testid="placeholder-loading"
      role="status"
      className={"kithwire-place-holder-2"}
    >
      {strings.LOADING}
    </div>
  );
}
