import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { describe, it, expect } from "vitest";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { createStandardTheme, StandardThemes } from "../theme/standard";

describe("Standard theme appearance", () => {
  it("builds each appearance with overrides on top", () => {
    expect(createStandardTheme()).toEqual(StandardThemes.light);
    const dark = createStandardTheme({
      appearance: "dark",
      overrides: { "--color-kithwire-text": "#123456" },
    });
    expect(dark["--color-kithwire-text"]).toBe("#123456");
    expect(dark["--color-kithwire-bubble-outgoing"]).toBe(
      StandardThemes.dark["--color-kithwire-bubble-outgoing"],
    );
    expect(dark["--color-kithwire-bubble-outgoing"]).not.toBe(
      StandardThemes.light["--color-kithwire-bubble-outgoing"],
    );
  });

  it("lets a host style actions separately from messages and choose the font and shape", () => {
    const overrides = {
      "--color-kithwire-action": "#101820",
      "--color-kithwire-action-text": "#ffffff",
      "--font-kithwire-ui": "Host Sans",
      "--radius-kithwire-bubble": "8px",
    };
    for (const appearance of ["light", "dark"] as const) {
      const theme = createStandardTheme({ appearance, overrides });
      expect(theme).toMatchObject(overrides);
      expect(theme["--color-kithwire-bubble-outgoing"]).toBe(
        StandardThemes[appearance]["--color-kithwire-bubble-outgoing"],
      );
    }
  });

  it("changes appearance without reconnecting or replacing consumer overrides", async () => {
    const client = new FakeChatClient("bob");
    const theme = createStandardTheme({
      appearance: "dark",
      overrides: { "--color-kithwire-text": "#123456" },
    });
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(
        <KithwireChatProvider client={client} userId="bob" appearance="light">
          <span>Conversation</span>
        </KithwireChatProvider>,
      );
    });
    await act(async () => {
      tree.update(
        <KithwireChatProvider
          client={client}
          userId="bob"
          appearance="dark"
          theme={theme}
        >
          <span>Conversation</span>
        </KithwireChatProvider>,
      );
    });
    const root = tree.root.findByProps({ "data-testid": "kithwire-chat-root" });
    expect(root.props["data-kithwire-appearance"]).toBe("dark");
    expect(root.props.style["--color-kithwire-text"]).toBe("#123456");
    expect(root.props.style["--color-kithwire-bubble-outgoing"]).toBe(
      StandardThemes.dark["--color-kithwire-bubble-outgoing"],
    );
    expect(
      client.sent.filter(
        (sent) => sent.type === "connect" || sent.type === "disconnect",
      ),
    ).toEqual([{ type: "connect", userId: "bob" }]);
    await act(async () => tree.unmount());
  });
});
