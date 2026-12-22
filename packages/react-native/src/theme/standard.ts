// Generated from docs/design/theme-source.json; run pnpm design:generate.
import type { ChatTheme, DeepPartial } from "./types";
export type ThemeAppearance = "light" | "dark";
export const StandardThemes: Record<ThemeAppearance, ChatTheme> = {
  light: {
    palette: {
      primary: "#4935B0",
      background: "#FFFFFF",
      surface: "#FFFFFF",
      text: "#18181D",
      textMuted: "#595969",
      border: "#E4E4EC",
      controlBorder: "#777786",
      bubbleIncoming: "#F1F1F2",
      bubbleOutgoing: "#6955E5",
      bubbleOutgoingText: "#FFFFFF",
      action: "#18181D",
      actionText: "#FFFFFF",
      error: "#BF2545",
      success: "#086A50",
      warning: "#914900",
      focus: "#6446CC",
      brand: "#6955E5",
    },
    typography: {
      fontFamily: "System",
      fontSize: {
        small: 12,
        medium: 14,
        large: 16,
        title: 18,
      },
    },
    spacing: {
      xs: 4,
      sm: 8,
      md: 12,
      card: 16,
      lg: 16,
      xl: 24,
      groupIn: 4,
      groupBetween: 16,
    },
    radius: {
      sm: 6,
      md: 8,
      control: 12,
      card: 24,
      bubble: 24,
      pill: 24,
    },
  },
  dark: {
    palette: {
      primary: "#BCAFFF",
      background: "#1B1B22",
      surface: "#1B1B22",
      text: "#F6F5FB",
      textMuted: "#B4B3C3",
      border: "#33333D",
      controlBorder: "#8F8E9F",
      bubbleIncoming: "#28282F",
      bubbleOutgoing: "#A595FF",
      bubbleOutgoingText: "#1C123D",
      action: "#F6F5FB",
      actionText: "#1B1B22",
      error: "#FF98AC",
      success: "#58DCB6",
      warning: "#F7BD66",
      focus: "#B4A5FF",
      brand: "#A595FF",
    },
    typography: {
      fontFamily: "System",
      fontSize: {
        small: 12,
        medium: 14,
        large: 16,
        title: 18,
      },
    },
    spacing: {
      xs: 4,
      sm: 8,
      md: 12,
      card: 16,
      lg: 16,
      xl: 24,
      groupIn: 4,
      groupBetween: 16,
    },
    radius: {
      sm: 6,
      md: 8,
      control: 12,
      card: 24,
      bubble: 24,
      pill: 24,
    },
  },
};
/** The Standard theme for an appearance, with optional palette, typography, spacing and radius overrides deep-merged on top. */
export function createStandardTheme({
  appearance = "light",
  overrides = {},
}: {
  appearance?: ThemeAppearance;
  overrides?: DeepPartial<ChatTheme>;
} = {}): ChatTheme {
  const base = StandardThemes[appearance];
  return {
    ...base,
    palette: { ...base.palette, ...overrides.palette },
    typography: {
      ...base.typography,
      ...overrides.typography,
      fontSize: {
        ...base.typography.fontSize,
        ...overrides.typography?.fontSize,
      },
    },
    spacing: base.spacing
      ? { ...base.spacing, ...overrides.spacing }
      : undefined,
    radius: base.radius ? { ...base.radius, ...overrides.radius } : undefined,
  };
}
