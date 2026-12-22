import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { ThemeProvider, ThemeToggle } from "@/components/theme-provider";
import { strings } from "@/strings";

const STORAGE_KEY = "kithwire-console-theme";

describe("ThemeProvider", () => {
  afterEach(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "";
    delete document.documentElement.dataset["kithwireAppearance"];
  });

  it("persists theme selection and updates root dark class, colorScheme, and data-kithwire-appearance", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );

    await user.click(screen.getByRole("button", { name: strings.theme.dark }));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(document.documentElement.dataset["kithwireAppearance"]).toBe("dark");

    await user.click(screen.getByRole("button", { name: strings.theme.light }));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(document.documentElement.dataset["kithwireAppearance"]).toBe(
      "light",
    );
  });

  it("reads saved preference from localStorage on mount and reacts to system changes", () => {
    let dark = true;
    const listeners = new Set<() => void>();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = (query: string) =>
      ({
        get matches() {
          return dark;
        },
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: (
          _event: string,
          fn: EventListenerOrEventListenerObject,
        ) => {
          if (typeof fn === "function")
            listeners.add(() => fn(new Event("change")));
        },
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList;

    try {
      window.localStorage.setItem(STORAGE_KEY, "system");
      render(
        <ThemeProvider>
          <ThemeToggle />
        </ThemeProvider>,
      );
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.dataset["kithwireAppearance"]).toBe(
        "system",
      );

      dark = false;
      act(() => {
        for (const listener of listeners) listener();
      });
      expect(document.documentElement.classList.contains("dark")).toBe(false);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
