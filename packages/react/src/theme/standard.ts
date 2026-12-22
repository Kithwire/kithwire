// Generated from docs/design/theme-source.json; run pnpm design:generate.
import type { WebTheme } from "./types";
export type ThemeAppearance = "light" | "dark";
export const StandardThemes: Record<ThemeAppearance, WebTheme> = {
  light: {
    "--color-kithwire-bg": "#FFFFFF",
    "--color-kithwire-surface": "#FFFFFF",
    "--color-kithwire-bubble-incoming": "#F1F1F2",
    "--color-kithwire-text": "#18181D",
    "--color-kithwire-text-muted": "#595969",
    "--color-kithwire-border": "#E4E4EC",
    "--color-kithwire-control-border": "#777786",
    "--color-kithwire-success": "#086A50",
    "--color-kithwire-warning": "#914900",
    "--color-kithwire-error": "#BF2545",
    "--color-kithwire-focus": "#6446CC",
    "--color-kithwire-primary": "#4935B0",
    "--color-kithwire-bubble-outgoing": "#6955E5",
    "--color-kithwire-bubble-outgoing-text": "#FFFFFF",
    "--color-kithwire-action": "#18181D",
    "--color-kithwire-action-text": "#FFFFFF",
    "--color-kithwire-brand": "#6955E5",
  },
  dark: {
    "--color-kithwire-bg": "#1B1B22",
    "--color-kithwire-surface": "#1B1B22",
    "--color-kithwire-bubble-incoming": "#28282F",
    "--color-kithwire-text": "#F6F5FB",
    "--color-kithwire-text-muted": "#B4B3C3",
    "--color-kithwire-border": "#33333D",
    "--color-kithwire-control-border": "#8F8E9F",
    "--color-kithwire-success": "#58DCB6",
    "--color-kithwire-warning": "#F7BD66",
    "--color-kithwire-error": "#FF98AC",
    "--color-kithwire-focus": "#B4A5FF",
    "--color-kithwire-primary": "#BCAFFF",
    "--color-kithwire-bubble-outgoing": "#A595FF",
    "--color-kithwire-bubble-outgoing-text": "#1C123D",
    "--color-kithwire-action": "#F6F5FB",
    "--color-kithwire-action-text": "#1B1B22",
    "--color-kithwire-brand": "#A595FF",
  },
};
/** The Standard theme for an appearance, with optional token overrides on top. */
export function createStandardTheme({
  appearance = "light",
  overrides = {},
}: {
  appearance?: ThemeAppearance;
  overrides?: WebTheme;
} = {}): WebTheme {
  return { ...StandardThemes[appearance], ...overrides };
}
