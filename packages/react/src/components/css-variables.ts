import type { CSSProperties } from "react";

/** Inline CSS custom properties; React's CSSProperties types no `--*` names. */
export function cssVariables(
  values: Record<`--${string}`, string | undefined>,
) {
  return values as CSSProperties;
}
