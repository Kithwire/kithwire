import * as RN from "react-native";

/**
 * Current system font scale, subscribing to live Dynamic Type / font-size
 * updates. Falls back to `1` in test mocks that omit `useWindowDimensions`.
 */
export function useFontScale(): number {
  const hook = (RN as { useWindowDimensions?: () => { fontScale?: number } })
    .useWindowDimensions;
  const dims = typeof hook === "function" ? hook() : undefined;
  const scale = dims?.fontScale;
  return typeof scale === "number" && Number.isFinite(scale) && scale > 0
    ? scale
    : 1;
}

/** Stable integer key that changes whenever live font scale changes. */
export function useFontScaleKey(): number {
  return Math.round(useFontScale() * 100);
}
