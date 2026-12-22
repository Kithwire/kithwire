"use client";

import { ToggleGroup } from "@base-ui/react/toggle-group";
import { Toggle } from "@base-ui/react/toggle";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { MonitorIcon, MoonIcon, SunIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { strings } from "@/strings";

export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "kithwire-console-theme";

const isTheme = (value: string | null): value is ThemePreference =>
  value === "system" || value === "light" || value === "dark";

function applyTheme(preference: ThemePreference) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const prefersDark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolvedDark =
    preference === "dark" || (preference === "system" && prefersDark);
  root.classList.toggle("dark", resolvedDark);
  root.style.colorScheme = resolvedDark ? "dark" : "light";
  root.dataset["kithwireAppearance"] = preference;
}

const ThemeContext = createContext<{
  theme: ThemePreference;
  setTheme: (next: ThemePreference) => void;
}>({ theme: "system", setTheme: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemePreference>("system");

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (isTheme(stored)) {
        setThemeState(stored);
        applyTheme(stored);
        return;
      }
    } catch {
      // Storage unavailable (private mode or sandboxed frame).
    }
    applyTheme("system");
  }, []);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

  const setTheme = (next: ThemePreference) => {
    setThemeState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage failures.
    }
  };

  return (
    <ThemeContext.Provider value={{ theme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);

const OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  Icon: typeof SunIcon;
}> = [
  { value: "light", label: strings.theme.light, Icon: SunIcon },
  { value: "dark", label: strings.theme.dark, Icon: MoonIcon },
  { value: "system", label: strings.theme.system, Icon: MonitorIcon },
];

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  return (
    <ToggleGroup<ThemePreference>
      value={[theme]}
      onValueChange={([next]) => {
        if (next) setTheme(next);
      }}
      className="inline-grid shrink-0 grid-cols-3 rounded-lg border bg-background p-0.5"
      aria-label={strings.theme.label}
    >
      {OPTIONS.map(({ value, label, Icon }) => {
        const active = theme === value;
        return (
          <Toggle
            key={value}
            value={value}
            title={label}
            aria-label={label}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center justify-center rounded-sm px-2 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active && "bg-card text-primary shadow-sm",
            )}
          >
            <Icon className="size-3.5" />
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}
