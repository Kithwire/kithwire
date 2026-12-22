import { CardRegistryContext } from "../components/cards/card-registry-context";
import { CardRegistry } from "../components/cards/CardRegistry";
import { builtinCardRenderers } from "../components/cards/builtins";
import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { Linking } from "react-native";
import { beforeAll, describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { AttachmentBubble } from "../components/messages/AttachmentBubble";
import { CustomCardBubble } from "../components/messages/CustomCardBubble";
import { ThemeProvider, useTheme } from "../providers/ThemeProvider";
import type { ChatTheme } from "../theme/types";
import { StandardThemes } from "../theme/standard";

const DarkTheme = StandardThemes.dark;
import { isHost } from "./helpers/queries";
const message: Message = {
  id: 1,
  channelId: "c",
  senderId: "alice",
  type: "file",
  content: "Files",
  metadata: {},
  clientMsgId: "m",
  isDeleted: false,
  createdAt: "2026-09-19T10:00:00Z",
  updatedAt: "2026-09-19T10:00:00Z",
  sendingStatus: "sent",
  attachments: [
    {
      id: 1,
      storageKey: "pdf",
      fileName: "notes.pdf",
      mimeType: "application/pdf",
      fileSize: 1234,
      url: "https://example.com/notes.pdf",
    },
    {
      id: 2,
      storageKey: "video",
      fileName: "demo.mp4",
      mimeType: "video/mp4",
      fileSize: 2048,
      url: "https://example.com/demo.mp4",
    },
  ],
};
beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});
describe("rich native content", () => {
  it("opens each attachment independently and displays a failed open", async () => {
    // What the OS was asked to open; the first request has no viewer.
    const opened: string[] = [];
    const openURL = Linking.openURL;
    Linking.openURL = async (url: string) => {
      if (opened.push(url) === 1) throw new Error("No viewer");
    };
    let view: ReactTestRenderer;
    await act(async () => {
      view = create(<AttachmentBubble message={message} />);
    });
    // Tiles describe what tapping does: documents open details, videos play.
    const button = (label: string) =>
      view.root.findAll(
        (n) => isHost(n, "Pressable") && n.props.accessibilityLabel === label,
      )[0]!;
    await act(async () => {
      await button("File details: notes.pdf").props.onPress();
    });
    expect(opened).toEqual([]);
    const handoff = () =>
      view.root
        .findAll(
          (n) =>
            typeof n.type === "string" &&
            n.props.testID === "attachment-sheet-action",
        )
        .at(-1)!;
    expect(handoff().props.accessibilityLabel).toBe(
      "Open / download: notes.pdf",
    );
    await act(async () => {
      await handoff().props.onPress();
    });
    expect(JSON.stringify(view!.toJSON())).toContain("Could not open file");
    expect(JSON.stringify(view!.toJSON())).not.toContain("No viewer");
    await act(async () => {
      await button("Play video: demo.mp4").props.onPress();
    });
    expect(handoff().props.accessibilityLabel).toBe("Play video: demo.mp4");
    await act(async () => {
      await handoff().props.onPress();
    });
    expect(opened).toEqual([
      "https://example.com/notes.pdf",
      "https://example.com/demo.mp4",
    ]);
    Linking.openURL = openURL;
  });
  it("supports malformed canonical action cards without sample renderers", async () => {
    let view: ReactTestRenderer;
    await act(async () => {
      view = create(
        <CardRegistryContext.Provider
          value={CardRegistry.fromMap(builtinCardRenderers)}
        >
          <CustomCardBubble
            message={{
              ...message,
              type: "custom",
              customType: "action_card",
              metadata: { title: "Review", actions: [null, { id: 2 }] },
            }}
          />
        </CardRegistryContext.Provider>,
      );
    });
    expect(JSON.stringify(view!.toJSON())).toContain("Review");
  });
  it("gives components the selected theme", async () => {
    let seen: ChatTheme | undefined;
    function Probe() {
      seen = useTheme();
      return null;
    }
    await act(async () => {
      create(
        <ThemeProvider theme={DarkTheme}>
          <Probe />
        </ThemeProvider>,
      );
    });
    expect(seen).toBe(DarkTheme);
  });
});

it("reuses styles for the same theme and creates new styles for a new theme", async () => {
  const { cacheThemeStyles } = await import("../theme/cacheThemeStyles");
  const cached = cacheThemeStyles((theme) => ({ color: theme.palette.text }));
  expect(cached(DarkTheme)).toBe(cached(DarkTheme));
  const other = { ...DarkTheme };
  expect(cached(other)).not.toBe(cached(DarkTheme));
});
