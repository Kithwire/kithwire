export interface ChatThemePalette {
  primary: string;
  background: string;
  surface: string;
  text: string;
  textMuted: string;
  /** Decorative dividers and card outlines; never the only edge of a control. */
  border: string;
  /** Boundary of every control whose edge is needed to perceive it (3:1). */
  controlBorder: string;
  bubbleIncoming: string;
  bubbleOutgoing: string;
  bubbleOutgoingText: string;
  /** Primary card button. Custom palettes without these use text on its inverse. */
  action?: string;
  actionText?: string;
  error: string;
  success: string;
  /** Reconnecting/offline connection banner. */
  warning: string;
  /** Keyboard focus indicator. */
  focus: string;
  /** Optional decorative brand anchor. */
  brand?: string;
}

export interface ChatThemeTypography {
  fontFamily: string;
  fontSize: { small: number; medium: number; large: number; title: number };
}

export interface ChatThemeSpacing {
  xs: number;
  sm: number;
  md: number;
  card: number;
  lg: number;
  xl: number;
  groupIn: number;
  groupBetween: number;
}

export interface ChatThemeRadius {
  sm: number;
  md: number;
  control: number;
  card: number;
  bubble: number;
  pill: number;
}

export interface ChatTheme {
  palette: ChatThemePalette;
  typography: ChatThemeTypography;
  spacing?: ChatThemeSpacing;
  radius?: ChatThemeRadius;
}

export type DeepPartial<T> = T extends object
  ? { [P in keyof T]?: DeepPartial<T[P]> }
  : T;
