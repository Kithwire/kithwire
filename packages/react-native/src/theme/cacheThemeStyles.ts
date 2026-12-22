import type { ChatTheme } from "./types";
/** Themes are immutable provider values; reuse styles across all rows sharing one. */
export function cacheThemeStyles<T>(
  factory: (theme: ChatTheme) => T,
): (theme: ChatTheme) => T {
  const cache = new WeakMap<ChatTheme, T>();
  return (theme) => {
    if (!cache.has(theme)) cache.set(theme, factory(theme));
    return cache.get(theme)!;
  };
}
