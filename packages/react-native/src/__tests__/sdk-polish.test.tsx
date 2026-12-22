import type React from "react";
import { act } from "react";
import { AccessibilityInfo } from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Channel, Message } from "@kithwire/chat-core";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { useTheme } from "../providers/ThemeProvider";
import { MessageRenderer } from "../components/messages/MessageRenderer";
import { MessageDateSeparator } from "../components/separators/MessageDateSeparator";
import { TextBubble } from "../components/messages/TextBubble";
import { DefaultChatHeader } from "../modules/Header";
import { DefaultMessageList } from "../modules/MessageList";
import { ConnectionStatusBanner } from "../components/indicators/ConnectionStatusBanner";
import { AttachmentTile } from "../components/messages/attachments/AttachmentTile";
import { AttachmentSheet } from "../components/messages/attachments/AttachmentSheet";
import { createChatFragment } from "../fragment/createChatFragment";
import { showKeyboard } from "./__mocks__/react-native";
import { flatStyle, hostNodes, isHost, visibleTexts } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "ch1",
    senderId: "alice",
    type: "text",
    content: "Hello",
    metadata: {},
    clientMsgId: "m1",
    isDeleted: false,
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

describe("React Native SDK polish and fixes", () => {
  it("supports themeOverrides while keeping appearance resolution", () => {
    let seenPrimary = "";
    let seenBodySize = 0;
    function Probe() {
      const theme = useTheme();
      seenPrimary = theme.palette.primary;
      seenBodySize = theme.typography.fontSize.large;
      return null;
    }
    act(() => {
      create(
        <KithwireChatProvider
          client={new FakeChatClient("u1")}
          userId="u1"
          appearance="dark"
          themeOverrides={{
            palette: { primary: "#123456" },
            typography: { fontSize: { large: 20 } },
          }}
        >
          <Probe />
        </KithwireChatProvider>,
      );
    });
    expect(seenPrimary).toBe("#123456");
    expect(seenBodySize).toBe(20);
  });

  it("propagates typography.fontSize.large to TextBubble and enables selectable", () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <KithwireChatProvider
          client={new FakeChatClient("u1")}
          userId="u1"
          themeOverrides={{ typography: { fontSize: { large: 22 } } }}
        >
          <TextBubble message={makeMsg()} isOwn={false} />
        </KithwireChatProvider>,
      );
    });
    const textNode = hostNodes(tree.root).find((n) => isHost(n, "Text"))!;
    expect(textNode.props["selectable"]).toBe(true);
    expect(flatStyle(textNode.props["style"])["fontSize"]).toBe(22);
  });

  it("omits MessageStatus on system messages and renders inline AgentBadge + reply quote", () => {
    let sysTree!: ReactTestRenderer;
    act(() => {
      sysTree = create(
        <MessageRenderer
          message={makeMsg({ type: "system", content: "Channel created" })}
          isOwn={false}
          groupWithPrev={false}
          groupWithNext={false}
        />,
      );
    });
    expect(
      hostNodes(sysTree.root).filter(
        (n) => n.props["testID"] === "message-status",
      ),
    ).toHaveLength(0);

    let agentTree!: ReactTestRenderer;
    act(() => {
      agentTree = create(
        <MessageRenderer
          message={makeMsg({
            id: 2,
            parentId: 1,
            senderId: "agent-1",
            sender: { userId: "agent-1", nickname: "Bot" },
            content: "Here is your answer",
          })}
          parentMessage={makeMsg({
            id: 1,
            senderId: "alice",
            sender: { userId: "alice", nickname: "Alice" },
            content: "Help please",
          })}
          isOwn={false}
          groupWithPrev={false}
          groupWithNext={false}
          senderIsAgent
        />,
      );
    });
    expect(
      hostNodes(agentTree.root).some(
        (n) => n.props["testID"] === "agent-badge",
      ),
    ).toBe(true);
    expect(visibleTexts(agentTree.root)).toContain("Reply to: Alice");
    expect(visibleTexts(agentTree.root)).toContain("Help please");
  });

  it("uses DATE_TODAY and DATE_YESTERDAY in MessageDateSeparator", () => {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    let todayTree!: ReactTestRenderer;
    let yesterdayTree!: ReactTestRenderer;
    act(() => {
      todayTree = create(<MessageDateSeparator date={today.toISOString()} />);
      yesterdayTree = create(
        <MessageDateSeparator date={yesterday.toISOString()} />,
      );
    });
    expect(visibleTexts(todayTree.root)).toEqual(["Today"]);
    expect(visibleTexts(yesterdayTree.root)).toEqual(["Yesterday"]);
  });

  it("wires onPressRight in DefaultChatHeader and sets alert role on ConnectionStatusBanner", () => {
    const onPressRight = vi.fn();
    const channel: Channel = {
      id: "ch1",
      type: "support",
      status: "active",
      participants: [],
      metadata: { name: "Support" },
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      unreadCount: 0,
    };
    let headerTree!: ReactTestRenderer;
    act(() => {
      headerTree = create(
        <DefaultChatHeader channel={channel} onPressRight={onPressRight} />,
      );
    });
    const actionBtn = hostNodes(headerTree.root).find(
      (n) => n.props["testID"] === "header-action",
    )!;
    expect(actionBtn).toBeDefined();
    act(() => {
      actionBtn.props["onPress"]();
    });
    expect(onPressRight).toHaveBeenCalledTimes(1);

    let bannerTree!: ReactTestRenderer;
    act(() => {
      bannerTree = create(<ConnectionStatusBanner state="reconnecting" />);
    });
    const banner = hostNodes(bannerTree.root).find(
      (n) => n.props["testID"] === "connection-banner",
    )!;
    expect(banner.props["accessibilityRole"]).toBe("alert");
    expect(banner.props["accessibilityLiveRegion"]).toBe("polite");
  });

  it("omits dangling separator in AttachmentTile when fileSize is missing", () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <AttachmentTile
          message={makeMsg({ type: "file" })}
          attachment={{
            id: 1,
            storageKey: "doc",
            fileName: "report.pdf",
            mimeType: "application/pdf",
            fileSize: Number.NaN,
            url: "https://example.com/report.pdf",
          }}
        />,
      );
    });
    const meta = hostNodes(tree.root).find(
      (n) => n.props["testID"] === "attachment-meta",
    )!;
    expect(visibleTexts(meta)).toEqual(["PDF"]);
  });

  it("does not leak hidden visible_to parent messages in reply quotes (P0)", () => {
    let listTree!: ReactTestRenderer;
    act(() => {
      listTree = create(
        <DefaultMessageList
          messages={[
            makeMsg({
              id: 10,
              clientMsgId: "secret-parent",
              senderId: "secret-user",
              sender: { userId: "secret-user", nickname: "SecretSender" },
              content: "Secret alice-only text",
              metadata: { visible_to: ["alice"] },
            }),
            makeMsg({
              id: 11,
              clientMsgId: "public-reply",
              senderId: "alice",
              sender: { userId: "alice", nickname: "Alice" },
              parentId: 10,
              content: "Public reply",
            }),
          ]}
          loading={false}
          currentUserId="bob"
          onLoadMore={() => {}}
        />,
      );
    });
    const flatList = hostNodes(listTree.root).find((n) =>
      isHost(n, "FlatList"),
    )!;
    const data = flatList.props["data"] as unknown[];
    const renderItem = flatList.props["renderItem"] as (info: {
      item: unknown;
      index: number;
    }) => React.ReactElement;
    const messageItem = data.find(
      (i) => (i as { kind?: string }).kind === "message",
    )!;
    let rowTree!: ReactTestRenderer;
    act(() => {
      rowTree = create(renderItem({ item: messageItem, index: 1 }));
    });
    const texts = visibleTexts(rowTree.root);
    expect(texts).toContain("Public reply");
    expect(texts.join(" ")).not.toContain("Secret alice-only text");
    expect(texts.join(" ")).not.toContain("SecretSender");
  });

  it("catches synchronous throwing custom renderMessage inside MessageErrorBoundary", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let listTree!: ReactTestRenderer;
    act(() => {
      listTree = create(
        <DefaultMessageList
          messages={[
            makeMsg({ id: 1, clientMsgId: "bad", content: "Broken" }),
            makeMsg({ id: 2, clientMsgId: "good", content: "Healthy" }),
          ]}
          loading={false}
          currentUserId="bob"
          onLoadMore={() => {}}
          renderMessage={({ message }) => {
            if (message.id === 1) throw new Error("sync boom");
            return <TextBubble message={message} isOwn={false} />;
          }}
        />,
      );
    });
    const flatList = hostNodes(listTree.root).find((n) =>
      isHost(n, "FlatList"),
    )!;
    const data = (flatList.props["data"] as Array<{ kind: string }>).filter(
      (i) => i.kind === "message",
    );
    const renderItem = flatList.props["renderItem"] as (info: {
      item: unknown;
      index: number;
    }) => React.ReactElement;

    let badRow!: ReactTestRenderer;
    let goodRow!: ReactTestRenderer;
    act(() => {
      badRow = create(renderItem({ item: data[0], index: 0 }));
      goodRow = create(renderItem({ item: data[1], index: 1 }));
    });
    expect(
      hostNodes(badRow.root).some(
        (n) => n.props["testID"] === "unknown-message",
      ),
    ).toBe(true);
    expect(visibleTexts(goodRow.root)).toContain("Healthy");
    spy.mockRestore();
  });

  it("supports opting out of SafeAreaView and KeyboardAvoidingView in createChatFragment", () => {
    const ChatFragment = createChatFragment();
    const channel: Channel = {
      id: "ch1",
      type: "support",
      status: "active",
      participants: [],
      metadata: { name: "Support" },
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      unreadCount: 0,
    };
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <KithwireChatProvider client={new FakeChatClient("u1")} userId="u1">
          <ChatFragment
            channel={channel}
            useSafeArea={false}
            avoidKeyboard={false}
          />
        </KithwireChatProvider>,
      );
    });
    expect(
      hostNodes(tree.root).filter((n) => isHost(n, "SafeAreaView")),
    ).toHaveLength(0);
    expect(
      hostNodes(tree.root).filter((n) => isHost(n, "KeyboardAvoidingView")),
    ).toHaveLength(0);
    expect(
      hostNodes(tree.root).some((n) => n.props["testID"] === "chat-fragment"),
    ).toBe(true);
  });

  it("defaults AttachmentSheet modal animationType to none before reduceMotion resolves", () => {
    const spy = vi
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockReturnValue(new Promise<boolean>(() => {}));
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <AttachmentSheet
          attachment={{
            id: 1,
            storageKey: "img",
            fileName: "photo.png",
            mimeType: "image/png",
            fileSize: 1024,
            url: "https://example.com/photo.png",
          }}
          kind="image"
          url="https://example.com/photo.png"
          usableUrl={async () => "https://example.com/photo.png"}
          onClose={() => {}}
        />,
      );
    });
    const modal = hostNodes(tree.root).find((n) => isHost(n, "Modal"))!;
    expect(modal.props["animationType"]).toBe("none");
    act(() => {
      tree.unmount();
    });
    spy.mockRestore();
  });

  it("restores the newest row after the iOS keyboard settles unless the reader scrolled away", () => {
    const scrollToOffset = vi.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <DefaultMessageList
          messages={[makeMsg({ id: 1 })]}
          loading={false}
          currentUserId="bob"
          onLoadMore={() => {}}
        />,
        {
          createNodeMock: (el) =>
            el.type === "FlatList" ? { scrollToOffset } : null,
        },
      );
    });
    const list = hostNodes(tree.root).find((n) => isHost(n, "FlatList"))!;
    const layout = (height: number) =>
      list.props["onLayout"]({ nativeEvent: { layout: { height } } });
    act(() => {
      list.props["onContentSizeChange"](390, 1800);
      layout(640);
      layout(339);
    });
    // UIKit can clamp the first scroll while the keyboard is animating.
    scrollToOffset.mockClear();
    act(showKeyboard);
    expect(scrollToOffset).toHaveBeenCalledExactlyOnceWith({
      offset: 1461,
      animated: false,
    });
    scrollToOffset.mockClear();
    act(() => {
      list.props["onScrollBeginDrag"]();
      showKeyboard();
      list.props["onScrollEndDrag"]({
        nativeEvent: {
          contentOffset: { y: 250 },
          layoutMeasurement: { height: 339 },
          contentSize: { height: 1800 },
        },
      });
      showKeyboard();
    });
    expect(scrollToOffset).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it("scrolls directly via scrollToOffset across initial batches and ignores non-user scroll events", () => {
    const scrollToOffset = vi.fn();
    const messages = Array.from({ length: 41 }, (_, i) =>
      makeMsg({
        id: i + 1,
        clientMsgId: `m-${i + 1}`,
        content: `Message ${i + 1}`,
      }),
    );
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <DefaultMessageList
          messages={messages}
          loading={false}
          currentUserId="bob"
          onLoadMore={() => {}}
        />,
        {
          createNodeMock: (el) => {
            if (el.type === "FlatList") {
              return { scrollToOffset };
            }
            return null;
          },
        },
      );
    });

    const flatList = hostNodes(tree.root).find((n) => isHost(n, "FlatList"))!;
    expect(flatList.props["initialNumToRender"]).toBe(50);

    // Content size arrives before layout height -> waits for onLayout
    act(() => {
      flatList.props["onContentSizeChange"](390, 900);
    });
    expect(scrollToOffset).not.toHaveBeenCalled();

    // Viewport layout arrives -> immediately scrolls to exact contentHeight - layoutHeight
    act(() => {
      flatList.props["onLayout"]({
        nativeEvent: { layout: { width: 390, height: 700 } },
      });
    });
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 200,
      animated: false,
    });

    // Programmatic/layout onScroll fires mid-list (no user drag) -> must NOT cancel auto-scroll
    act(() => {
      flatList.props["onScroll"]({
        nativeEvent: {
          contentOffset: { y: 400 },
          layoutMeasurement: { height: 700 },
          contentSize: { height: 3400 },
        },
      });
    });

    // Full 41-message height settles -> scrolls directly to 3400 - 700 = 2700 without animation
    act(() => {
      flatList.props["onContentSizeChange"](390, 3400);
    });
    expect(scrollToOffset).toHaveBeenCalledTimes(2);
    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 2700,
      animated: false,
    });

    // Once newest message enters viewport, subsequent arrivals animate
    const data = flatList.props["data"] as Array<{ key: string; kind: string }>;
    const lastItem = data[data.length - 1]!;
    act(() => {
      flatList.props["onViewableItemsChanged"]({
        viewableItems: [{ item: lastItem, isViewable: true }],
      });
      flatList.props["onContentSizeChange"](390, 3500);
    });
    expect(scrollToOffset).toHaveBeenCalledTimes(3);
    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 2800,
      animated: true,
    });

    // React Native emits momentum callbacks for animated scrollToOffset too.
    // An older animation can end before the next image and card settle.
    const partial = {
      nativeEvent: {
        contentOffset: { y: 2700 },
        layoutMeasurement: { height: 700 },
        contentSize: { height: 3500 },
      },
    };
    act(() => {
      flatList.props["onMomentumScrollBegin"]();
      flatList.props["onScroll"](partial);
      flatList.props["onMomentumScrollEnd"](partial);
      flatList.props["onContentSizeChange"](390, 3580);
    });
    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 2880,
      animated: true,
    });
    scrollToOffset.mockClear();

    // User drags upward away from bottom -> stops auto-scrolling
    act(() => {
      flatList.props["onScrollBeginDrag"]();
      flatList.props["onScroll"]({
        nativeEvent: {
          contentOffset: { y: 100 },
          layoutMeasurement: { height: 700 },
          contentSize: { height: 3500 },
        },
      });
      flatList.props["onScrollEndDrag"]({
        nativeEvent: {
          contentOffset: { y: 100 },
          layoutMeasurement: { height: 700 },
          contentSize: { height: 3500 },
        },
      });
      flatList.props["onContentSizeChange"](390, 3600);
    });
    expect(scrollToOffset).not.toHaveBeenCalled();

    // User drags back to bottom -> resumes auto-scrolling
    act(() => {
      flatList.props["onScrollBeginDrag"]();
      flatList.props["onScrollEndDrag"]({
        nativeEvent: {
          contentOffset: { y: 2890 },
          layoutMeasurement: { height: 700 },
          contentSize: { height: 3600 },
        },
      });
      flatList.props["onContentSizeChange"](390, 3700);
    });
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 3000,
      animated: true,
    });
  });
});
