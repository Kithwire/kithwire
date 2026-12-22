import React, {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type { ChatTheme, DeepPartial } from "../theme/types";
import { useColorScheme } from "react-native";
import {
  createStandardTheme,
  StandardThemes,
  type ThemeAppearance,
} from "../theme/standard";

const ThemeContext = createContext<ChatTheme>(StandardThemes.light);

interface Props {
  theme?: ChatTheme;
  /**
   * Partial overrides merged onto the resolved Standard theme (including when
   * `appearance="system"`). Ignored when an explicit `theme` is supplied.
   */
  themeOverrides?: DeepPartial<ChatTheme>;
  /**
   * Theme appearance. Defaults to `"light"`; pass `"system"` to follow the
   * device colour scheme. Ignored when an explicit `theme` is supplied.
   */
  appearance?: ThemeAppearance | "system";
  children: ReactNode;
}

export function ThemeProvider({
  theme,
  themeOverrides,
  appearance = "light",
  children,
}: Props) {
  // Hooks must run unconditionally; the value is only used for "system".
  const system = useColorScheme();
  const resolved =
    appearance === "system"
      ? system === "dark"
        ? "dark"
        : "light"
      : appearance;
  const value = useMemo(() => {
    if (theme) return theme;
    if (themeOverrides) {
      return createStandardTheme({
        appearance: resolved,
        overrides: themeOverrides,
      });
    }
    return StandardThemes[resolved];
  }, [theme, themeOverrides, resolved]);
  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

export function useTheme(): ChatTheme {
  return useContext(ThemeContext);
}
