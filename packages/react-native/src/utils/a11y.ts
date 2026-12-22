import * as RN from "react-native";

/** Politely announce a status update to VoiceOver / TalkBack when supported. */
export function announceForAccessibility(message: string): void {
  if (!message.trim()) return;
  const info = RN.AccessibilityInfo as {
    announceForAccessibility?: (text: string) => void;
  };
  if (typeof info?.announceForAccessibility === "function") {
    info.announceForAccessibility(message);
  }
}

/** Return screen-reader focus to a specific host node when supported. */
export function focusAccessibilityNode(ref: unknown): void {
  if (!ref) return;
  const findHandle = (
    RN as { findNodeHandle?: (node: unknown) => number | null }
  ).findNodeHandle;
  const info = RN.AccessibilityInfo as {
    setAccessibilityFocus?: (reactTag: number) => void;
  };
  if (
    typeof findHandle !== "function" ||
    typeof info?.setAccessibilityFocus !== "function"
  ) {
    return;
  }
  const tag = findHandle(ref);
  if (typeof tag === "number" && tag > 0) {
    info.setAccessibilityFocus(tag);
  }
}
