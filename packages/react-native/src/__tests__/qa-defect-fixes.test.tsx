import React, { act } from "react";
import { AccessibilityInfo } from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Channel, Message } from "@kithwire/chat-core";
import { FakeChatClient, makeMessage } from "@kithwire/chat-core/testing";
import { Avatar, avatarInitials } from "../components/Avatar";
import { ConnectionStatusBanner } from "../components/indicators/ConnectionStatusBanner";
import { KithwireChannel } from "../components/KithwireChannel";
import { MessageRenderer } from "../components/messages/MessageRenderer";
import { ReasoningPanel } from "../components/messages/ReasoningPanel";
import { isRtlParagraph } from "../components/messages/rtl";
import { TextBubble } from "../components/messages/TextBubble";
import { DefaultChatInput } from "../modules/Input";
import { DefaultMessageList } from "../modules/MessageList";
import type { PlatformServices } from "../platform/types";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { byTestId, flatStyle, hostNodes, isHost } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let view: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.restoreAllMocks();
});

const baseChannel: Channel = {
  id: "ch1",
  type: "group",
  status: "active",
  participants: [],
  metadata: { name: "QA Room" },
  createdAt: "2026-12-20T00:00:00Z",
  updatedAt: "2026-12-20T00:00:00Z",
  unreadCount: 0,
};

describe("RN QA P2/P3 defect regression coverage", () => {
  it("detects RTL paragraphs and right-aligns Arabic/Hebrew in TextBubble (IOS-RN-P2-1)", () => {
    expect(isRtlParagraph("مرحبا بالعالم")).toBe(true);
    expect(isRtlParagraph("שלום עולם 2026")).toBe(true);
    expect(isRtlParagraph("Hello world")).toBe(false);

    const rtlMsg = makeMessage(1, { content: "مرحبا بالعالم" });
    act(() => {
      view = create(<TextBubble message={rtlMsg} isOwn={false} />);
    });
    const text = hostNodes(view!.root).find((n) => isHost(n, "Text"));
    expect(flatStyle(text?.props["style"])).toMatchObject({
      writingDirection: "rtl",
      textAlign: "right",
    });
  });

  it("sets non-duplicated accessible label, disabled state, and send announcement on DefaultChatInput (IOS-RN-P2-3, IOS-RN-P2-4, KW-RN-A11Y-002)", () => {
    const announceSpy = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    const onSend = vi.fn();
    act(() => {
      view = create(<DefaultChatInput onSend={onSend} disabled />);
    });
    const input = byTestId(view!.root, "message-input");
    expect(input.props["accessibilityLabel"]).toBe("Message");
    expect(input.props["placeholder"]).toBe("Type a message");
    expect(input.props["accessibilityState"]).toEqual({ disabled: true });

    act(() => {
      view!.update(<DefaultChatInput onSend={onSend} disabled={false} />);
    });
    act(() => {
      byTestId(view!.root, "message-input").props["onChangeText"]("Hello");
    });
    act(() => {
      byTestId(view!.root, "send-button").props["onPress"]();
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(announceSpy).not.toHaveBeenCalledWith("Message sent");
  });

  it("announces connection loss and recovery on ConnectionStatusBanner (KW-RN-A11Y-001)", () => {
    const announceSpy = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    act(() => {
      view = create(<ConnectionStatusBanner state="connected" />);
    });
    act(() => {
      view!.update(<ConnectionStatusBanner state="reconnecting" />);
    });
    expect(announceSpy).toHaveBeenCalledWith("Reconnecting...");
    act(() => {
      view!.update(<ConnectionStatusBanner state="connected" />);
    });
    expect(announceSpy).toHaveBeenCalledWith("Reconnected");
  });

  it("uses minIndexForVisible: 1 and removeClippedSubviews: false on DefaultMessageList (KW-RN-CONN-HIST-001, KW-RN-A11Y-004)", () => {
    const msgs = [makeMessage(1, { content: "One" })];
    act(() => {
      view = create(
        <DefaultMessageList
          messages={msgs}
          loading={false}
          currentUserId="u1"
          onLoadMore={() => {}}
        />,
      );
    });
    const flatList = hostNodes(view!.root).find((n) => isHost(n, "FlatList"));
    expect(flatList?.props["maintainVisibleContentPosition"]).toEqual({
      minIndexForVisible: 1,
    });
    expect(flatList?.props["removeClippedSubviews"]).toBe(false);
  });

  it("groups plain text message rows for unified accessibility traversal (KW-RN-A11Y-004)", () => {
    const msg: Message = makeMessage(10, {
      senderId: "u2",
      sender: { userId: "u2", nickname: "Bob" },
      content: "Unified row text",
    });
    act(() => {
      view = create(
        <MessageRenderer
          message={msg}
          isOwn={false}
          groupWithPrev={false}
          groupWithNext={false}
        />,
      );
    });
    const row = byTestId(view!.root, "message-text");
    expect(row.props["accessible"]).toBe(true);
    expect(String(row.props["accessibilityLabel"])).toContain("Bob");
    expect(String(row.props["accessibilityLabel"])).toContain(
      "Unified row text",
    );
  });

  it("caps Avatar initials font scaling so initials stay inside the circle (IOS-RN-P3-2)", () => {
    act(() => {
      view = create(<Avatar name="QA Room" size={36} />);
    });
    const text = hostNodes(view!.root).find((n) => isHost(n, "Text"));
    expect(text?.props["maxFontSizeMultiplier"]).toBeLessThanOrEqual(1.2);
  });

  it("offers Photo and Document choices from KithwireChannel attach and invokes pickImage (KW-RN-CONN-UPL-001, IOS-RN-P3-5)", async () => {
    const pickImage = vi.fn(async () => ({ status: "cancelled" as const }));
    const pickDocument = vi.fn(async () => ({ status: "cancelled" as const }));
    const unused = () => Promise.reject(new Error("unused"));
    const platformServices: PlatformServices = {
      file: { pickImage, pickDocument, downloadFile: unused },
    };
    const client = new FakeChatClient("u1");
    client.connectionState = "connected";
    client.answerGetChannel = async () => baseChannel;
    client.answerGetMessages = async () => ({ messages: [], hasMore: false });

    await act(async () => {
      view = create(
        <KithwireChatProvider
          client={client}
          userId="u1"
          platformServices={platformServices}
        >
          <KithwireChannel channelId="ch1" />
        </KithwireChatProvider>,
      );
    });
    await act(async () => {
      byTestId(view!.root, "attach-button").props["onPress"]();
    });
    expect(byTestId(view!.root, "attach-source-sheet")).toBeTruthy();
    await act(async () => {
      byTestId(view!.root, "attach-photo").props["onPress"]();
    });
    expect(pickImage).toHaveBeenCalledTimes(1);
    expect(pickDocument).not.toHaveBeenCalled();
  });

  it("avatarInitials skips punctuation-only separators in channel and group names", () => {
    expect(avatarInitials("QA · i18n & history")).toBe("QI");
    expect(avatarInitials("Alice & Bob")).toBe("AB");
    expect(avatarInitials("UI Review · Files")).toBe("UR");
    expect(avatarInitials("🎉")).toBe("🎉");
  });

  it("DefaultChatInput exposes an accessible disabled wrapper when disabled for iOS Fabric AX", async () => {
    await act(async () => {
      view = create(<DefaultChatInput onSend={vi.fn()} disabled />);
    });
    const input = byTestId(view!.root, "message-input");
    expect(input.props["editable"]).toBe(false);
    expect(input.props["accessibilityElementsHidden"]).toBe(true);
    expect(input.props["importantForAccessibility"]).toBe(
      "no-hide-descendants",
    );
    const disabledWrappers = view!.root.findAll(
      (node) =>
        isHost(node, "View") &&
        node.props["accessible"] === true &&
        node.props["accessibilityLabel"] === "Message" &&
        node.props["accessibilityState"]?.disabled === true &&
        node.props["pointerEvents"] === "none",
    );
    expect(disabledWrappers).toHaveLength(1);
  });

  it("ReasoningPanel exposes a clean accessibilityLabel without the triangle glyph (KW-RN-A11Y-NEW-002)", () => {
    act(() => {
      view = create(<ReasoningPanel reasoning="Step 1" />);
    });
    const toggle = byTestId(view!.root, "reasoning-toggle");
    expect(toggle.props["accessibilityLabel"]).toBe("Reasoning");
    expect(toggle.props["accessibilityState"]).toEqual({ expanded: false });
  });

  it("MessageRenderer does not read pending own messages as Sent (KW-RN-CONN-A11Y-NEW-001)", () => {
    const pendingMsg: Message = makeMessage(0, {
      senderId: "u1",
      content: "In flight",
      sendingStatus: "pending",
    });
    act(() => {
      view = create(
        <MessageRenderer
          message={pendingMsg}
          isOwn={true}
          groupWithPrev={false}
          groupWithNext={false}
        />,
      );
    });
    const row = byTestId(view!.root, "message-text");
    expect(String(row.props["accessibilityLabel"])).toContain("Sending");
    expect(String(row.props["accessibilityLabel"])).not.toContain("Sent");
  });
});
