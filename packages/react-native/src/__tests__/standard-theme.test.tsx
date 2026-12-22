import React, { act } from "react";
import * as Native from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { describe, it, expect, vi } from "vitest";
import { ThemeProvider, useTheme } from "../providers/ThemeProvider";
import { createStandardTheme, StandardThemes } from "../theme/standard";
import type { ChatTheme } from "../theme/types";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";

const stubClient = new FakeChatClient();

describe("Standard theme appearance", () => {
  it("defaults to the light theme even on a dark device", () => {
    const scheme = vi.spyOn(Native, "useColorScheme").mockReturnValue("dark");
    let current: ChatTheme | undefined;
    function Probe() {
      current = useTheme();
      return null;
    }
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <ThemeProvider>
          <Probe />
        </ThemeProvider>,
      );
    });
    expect(current).toBe(StandardThemes.light);
    act(() => {
      tree.update(
        <KithwireChatProvider client={stubClient} userId="u1">
          <Probe />
        </KithwireChatProvider>,
      );
    });
    expect(current).toBe(StandardThemes.light);
    act(() => tree.unmount());
    scheme.mockRestore();
  });

  it("follows the device for the system appearance and preserves explicit overrides", () => {
    const scheme = vi.spyOn(Native, "useColorScheme").mockReturnValue("dark");
    let current: ChatTheme | undefined;
    function Probe() {
      current = useTheme();
      return null;
    }
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <ThemeProvider appearance="system">
          <Probe />
        </ThemeProvider>,
      );
    });
    expect(current).toBe(StandardThemes.dark);
    const custom = createStandardTheme({
      appearance: "light",
      overrides: {
        palette: { text: "#123456" },
        typography: { fontSize: { large: 20 } },
      },
    });
    act(() => {
      tree.update(
        <ThemeProvider appearance="dark" theme={custom}>
          <Probe />
        </ThemeProvider>,
      );
    });
    expect(current?.palette.text).toBe("#123456");
    expect(current?.palette.bubbleOutgoing).toBe(
      StandardThemes.light.palette.bubbleOutgoing,
    );
    expect(current?.palette.bubbleOutgoing).not.toBe(
      StandardThemes.dark.palette.bubbleOutgoing,
    );
    expect(current?.typography.fontSize.large).toBe(20);
    expect(current?.typography.fontSize.small).toBe(
      StandardThemes.light.typography.fontSize.small,
    );
    expect(StandardThemes.light.palette.text).not.toBe("#123456");
    act(() => tree.unmount());
    scheme.mockRestore();
  });

  it("deep-merges partial spacing and radius overrides while preserving sibling defaults", () => {
    const custom = createStandardTheme({
      appearance: "dark",
      overrides: {
        spacing: { xs: 2 },
        radius: { card: 8 },
      },
    });
    expect(custom.spacing?.xs).toBe(2);
    expect(custom.spacing?.sm).toBe(StandardThemes.dark.spacing?.sm);
    expect(custom.spacing?.groupBetween).toBe(
      StandardThemes.dark.spacing?.groupBetween,
    );
    expect(custom.radius?.card).toBe(8);
    expect(custom.radius?.bubble).toBe(StandardThemes.dark.radius?.bubble);
    expect(StandardThemes.dark.spacing?.xs).not.toBe(2);
    expect(StandardThemes.dark.radius?.card).not.toBe(8);
  });
});
