import type React from "react";
import { act } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { create, type ReactTestRenderer } from "react-test-renderer";
import type { Channel, Message, StreamActivityItem } from "@kithwire/chat-core";
import { deferred, FakeChatClient } from "@kithwire/chat-core/testing";
import { ActivityList } from "../components/messages/ActivityList";
import { AttachmentBubble } from "../components/messages/AttachmentBubble";
import { TextBubble } from "../components/messages/TextBubble";
import { MessageRenderer } from "../components/messages/MessageRenderer";
import { ActionCard } from "../components/cards/ActionCard";
import { LinkPreviewCard } from "../components/cards/LinkPreviewCard";
import { Avatar, avatarInitials } from "../components/Avatar";
import { KithwireIcon } from "../components/icons/KithwireIcon";
import { iconAssets } from "../components/icons/assets";
import { DefaultChatHeader } from "../modules/Header";
import { LocalizationProvider } from "../localization/provider";
import { EnglishStringSet } from "../localization/en";
import { ThemeProvider } from "../providers/ThemeProvider";
import { ChatProvider } from "../providers/ChatProvider";
import { createStandardTheme, StandardThemes } from "../theme/standard";
import * as sdk from "../index";
import {
  byRole,
  byRole as roleNodes,
  isHost,
  visibleTexts,
} from "./helpers/queries";

const theme = StandardThemes.light;
const p = theme.palette;

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

function render(ui: React.ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(ui);
  });
  return renderer;
}

// Host nodes only: composite components forward the same props.
function hosts(r: ReactTestRenderer, type: string) {
  return r.root.findAll((n) => n.type === type);
}

function byTestId(r: ReactTestRenderer, testID: string) {
  return r.root.findAll(
    (n) => typeof n.type === "string" && n.props.testID === testID,
  );
}

type Style = Record<string, unknown>;
function flatten(style: unknown): Style {
  if (typeof style === "function") return flatten(style({ pressed: false }));
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten));
  return style && typeof style === "object" ? (style as Style) : {};
}

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "ch1",
    senderId: "u2",
    type: "text",
    content: "hello",
    metadata: {},
    clientMsgId: "c1",
    isDeleted: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

describe("ActivityList", () => {
  const done: StreamActivityItem[] = [
    { id: "a", label: "Search", status: "done" },
    { id: "b", label: "Book", status: "done" },
  ];

  it("collapses a finished run behind a plural-aware toggle that exposes expanded state", () => {
    const r = render(<ActivityList items={done} />);
    const toggle = () => byTestId(r, "activity-toggle")[0]!;
    expect(toggle().props.accessibilityState).toEqual({ expanded: false });
    expect(JSON.stringify(r.toJSON())).toContain("2 steps completed");
    expect(byTestId(r, "activity-item-done")).toHaveLength(0);
    act(() => toggle().props.onPress());
    expect(toggle().props.accessibilityState).toEqual({ expanded: true });
    expect(byTestId(r, "activity-item-done")).toHaveLength(2);
    act(() => toggle().props.onPress());
    expect(byTestId(r, "activity-item-done")).toHaveLength(0);
  });

  it("uses the singular summary for one step", () => {
    expect(EnglishStringSet.ACTIVITY_COMPLETE(1)).toBe("1 step completed");
    expect(EnglishStringSet.ACTIVITY_COMPLETE(3)).toBe("3 steps completed");
  });

  it("shows in-progress rows without a toggle, with distinct pending/running icons and localised status labels", () => {
    const r = render(
      <LocalizationProvider
        strings={{
          ACTIVITY_STATUS_PENDING: "en attente",
          ACTIVITY_STATUS_RUNNING: "en cours",
        }}
      >
        <ActivityList
          items={[
            { id: "a", label: "Search", status: "running" },
            { id: "b", label: "Book", status: "pending" },
          ]}
        />
      </LocalizationProvider>,
    );
    expect(byTestId(r, "activity-toggle")).toHaveLength(0);
    const running = byTestId(r, "activity-item-running")[0]!;
    const pending = byTestId(r, "activity-item-pending")[0]!;
    expect(running.props.accessibilityLabel).toBe("Search: en cours");
    expect(pending.props.accessibilityLabel).toBe("Book: en attente");
    const icon = (row: typeof running) =>
      row.findAll((n) => isHost(n, "Image"))[0]!.props.source.uri;
    expect(icon(running)).toBe(iconAssets.running);
    expect(icon(pending)).toBe(iconAssets.pending);
    expect(iconAssets.running).not.toBe(iconAssets.pending);
  });
});

describe("KithwireIcon", () => {
  it("tints with the given colour, falling back to the theme's muted text", () => {
    const r = render(
      <ThemeProvider theme={theme}>
        <KithwireIcon name="check" color="#123456" size={16} />
        <KithwireIcon name="file" />
      </ThemeProvider>,
    );
    const [tinted, plain] = hosts(r, "Image");
    expect(tinted!.props.source.uri).toBe(iconAssets.check);
    expect(flatten(tinted!.props.style).tintColor).toBe("#123456");
    expect(flatten(plain!.props.style).tintColor).toBe(p.textMuted);
    expect(tinted!.props.accessible).toBe(false);
  });

  it("ships the running icon as a valid PNG data URI", () => {
    const [, b64] = iconAssets.running.split(",");
    const bytes = Buffer.from(b64!, "base64");
    expect(iconAssets.running.startsWith("data:image/png;base64,")).toBe(true);
    expect(bytes.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  });
});

describe("TextBubble", () => {
  it("uses the host radius on every corner for both senders", () => {
    const r = render(
      <ThemeProvider
        theme={createStandardTheme({
          overrides: { radius: { bubble: 12, sm: 4 } },
        })}
      >
        <TextBubble message={makeMsg()} isOwn={false} />
        <TextBubble message={makeMsg()} isOwn />
      </ThemeProvider>,
    );
    const bubbles = byTestId(r, "text-bubble");
    expect(bubbles).toHaveLength(2);
    for (const bubble of bubbles) {
      const style = flatten(bubble.props.style);
      expect(style.borderRadius).toBe(12);
      expect(style.borderBottomStartRadius).toBeUndefined();
      expect(style.borderBottomEndRadius).toBeUndefined();
    }
  });
});

describe("Avatar", () => {
  it("derives up to two surrogate-safe initials and skips empty parts", () => {
    expect(avatarInitials("Ada Lovelace")).toBe("AL");
    expect(avatarInitials("  ada   byron  lovelace ")).toBe("AB");
    expect(avatarInitials("😀 smile")).toBe("😀S");
    expect(avatarInitials("𝒜lice")).toBe("𝒜");
    expect(avatarInitials("   ")).toBe("");
  });

  it("is decorative in both the initials and image variants", () => {
    const r = render(
      <>
        <Avatar name="Ada Lovelace" />
        <Avatar name="Ada Lovelace" url="https://example.com/a.png" />
      </>,
    );
    const initials = byTestId(r, "avatar-initials")[0]!;
    const image = byTestId(r, "avatar-image")[0]!;
    for (const node of [initials, image]) {
      expect(node.props.accessible).toBe(false);
      expect(node.props.accessibilityElementsHidden).toBe(true);
      expect(node.props.importantForAccessibility).toBe("no-hide-descendants");
      expect(node.props.accessibilityLabel).toBeUndefined();
    }
    expect(JSON.stringify(r.toJSON())).toContain('"AL"');
  });
});

describe("LinkPreviewCard host", () => {
  const card = (url: string) =>
    render(
      <LinkPreviewCard
        metadata={{ url, title: "T" }}
        content=""
        message={makeMsg({ type: "custom" })}
        customType="link"
        messageId={1}
        actions={[]}
        currentUserId="u1"
        senderIsAgent={false}
        onAction={async () => {}}
      />,
    );

  it("shows only the host and port of the link", () => {
    const r = card("https://example.com:8443/p?x=1#f");
    expect(visibleTexts(r.root)).toEqual(["example.com:8443", "T"]);
  });

  it("refuses a link whose host differs between URL parsers", () => {
    const r = card("https://evil.example\\@trusted.example/login");
    expect(visibleTexts(r.root)).toEqual(["T"]);
    expect(byRole(r.root, "link")[0]?.props["disabled"]).toBe(true);
  });
});

describe("attachment tiles", () => {
  it("labels each tile with what tapping it does", async () => {
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(
        <AttachmentBubble
          message={makeMsg({
            type: "file",
            content: "",
            attachments: [
              {
                id: 1,
                storageKey: "doc",
                fileName: "README",
                mimeType: "text/plain",
                fileSize: 1,
                url: "https://example.com/readme",
              },
              {
                id: 2,
                storageKey: "vid",
                fileName: "demo.mp4",
                mimeType: "video/mp4",
                fileSize: 0,
                url: "https://example.com/demo.mp4",
              },
            ],
          })}
        />,
      );
    });
    const labels = byTestId(r, "attachment-open").map(
      (n) => n.props.accessibilityLabel,
    );
    expect(labels).toEqual(["File details: README", "Play video: demo.mp4"]);
    const meta = byTestId(r, "attachment-meta").map((n) =>
      [n.props.children].flat().join(""),
    );
    expect(meta).toEqual(["FILE · 1 B", "MP4 · 0 B"]);

    await act(async () => {
      await byTestId(r, "attachment-open")[1]!.props.onPress();
    });
    const action = byTestId(r, "attachment-sheet-action")[0]!;
    expect(action.props.accessibilityLabel).toBe("Play video: demo.mp4");
    expect(JSON.stringify(r.toJSON())).not.toContain(
      EnglishStringSet.DOCUMENT_HINT,
    );
  });

  it("announces Opening… while a refresh is in flight", async () => {
    const page = deferred<{ messages: Message[]; hasMore: boolean }>();
    const client = new FakeChatClient("u1");
    client.connectionState = "connected";
    client.answerGetMessages = () => page.promise;
    const message = makeMsg({
      id: 7,
      type: "file",
      content: "",
      attachments: [
        {
          id: 3,
          storageKey: "doc",
          fileName: "notes.pdf",
          mimeType: "application/pdf",
          fileSize: 2048,
          url: "",
        },
      ],
    });
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(
        <ChatProvider client={client} userId="u1">
          <AttachmentBubble message={message} />
        </ChatProvider>,
      );
    });
    const tile = () => byTestId(r, "attachment-open")[0]!;
    let pending!: Promise<void>;
    act(() => {
      pending = tile().props.onPress();
    });
    expect(tile().props.accessibilityLabel).toBe(EnglishStringSet.OPENING);
    expect(tile().props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => {
      page.resolve({
        messages: [
          {
            ...message,
            attachments: [
              {
                ...message.attachments![0]!,
                url: "https://example.com/notes.pdf",
              },
            ],
          },
        ],
        hasMore: false,
      });
      await pending;
    });
    expect(tile().props.accessibilityLabel).toBe("File details: notes.pdf");
  });
});

describe("ActionCard layout", () => {
  it("offers each action as a button, in order, under the title and body", () => {
    const r = render(
      <ThemeProvider theme={theme}>
        <ActionCard
          metadata={{
            title: "Confirm",
            body: "Keep the 10:30 slot?",
            actions: [
              { id: "yes", label: "Keep it" },
              { id: "no", label: "Reschedule" },
            ],
          }}
          content=""
          message={makeMsg({ type: "custom" })}
          customType="action_card"
          messageId={1}
          actions={[]}
          currentUserId="u1"
          senderIsAgent={false}
          onAction={async () => {}}
        />
      </ThemeProvider>,
    );
    expect(visibleTexts(r.root)).toEqual([
      "Confirm",
      "Keep the 10:30 slot?",
      "Keep it",
      "Reschedule",
    ]);
    expect(
      roleNodes(r.root, "button").map((button) => visibleTexts(button)),
    ).toEqual([["Keep it"], ["Reschedule"]]);
  });
});

describe("header and message rows", () => {
  it("labels the header back button from the string set", () => {
    const channel: Channel = {
      id: "ch1",
      type: "support",
      status: "active",
      metadata: {},
      participants: [],
      createdAt: "",
      updatedAt: "",
      unreadCount: 0,
    };
    const r = render(
      <LocalizationProvider strings={{ BACK: "Retour" }}>
        <DefaultChatHeader channel={channel} onPressLeft={() => {}} />
      </LocalizationProvider>,
    );
    expect(byTestId(r, "header-back")[0]!.props.accessibilityLabel).toBe(
      "Retour",
    );
  });

  it("counts the participants in the header instead of listing their ids", () => {
    const member = (userId: string, isAgent = false) => ({
      userId,
      role: "member",
      metadata: {},
      joinedAt: "",
      isOnline: !isAgent,
      isAgent,
    });
    const channel: Channel = {
      id: "ch1",
      type: "support",
      status: "active",
      metadata: {},
      participants: [member("user-7f3a"), member("agent-eve", true)],
      createdAt: "",
      updatedAt: "",
      unreadCount: 0,
    };
    const shown = visibleTexts(
      render(<DefaultChatHeader channel={channel} />).root,
    );
    expect(shown).toEqual(
      expect.arrayContaining(["2 participants", "Agent", "1 online"]),
    );
    expect(shown.join(" ")).not.toMatch(/user-7f3a|agent-eve/);
  });

  it("hides incomplete presence but keeps a confirmed zero online", () => {
    const offline = {
      userId: "bob",
      role: "member",
      metadata: {},
      joinedAt: "",
      isAgent: false,
      isOnline: false,
      presenceKnown: true,
    };
    const unknown = { ...offline, userId: "eve", presenceKnown: false };
    const online = (
      participants: Channel["participants"],
      presence?: Map<string, "online" | "offline">,
    ) => {
      const channel: Channel = {
        id: "ch1",
        type: "group",
        status: "active",
        metadata: {},
        participants,
        createdAt: "",
        updatedAt: "",
        unreadCount: 0,
      };
      return byTestId(
        render(<DefaultChatHeader channel={channel} presence={presence} />),
        "header-online",
      );
    };
    expect(online([])).toHaveLength(0);
    expect(online([unknown])).toHaveLength(0);
    expect(online([{ ...offline, isOnline: true }, unknown])).toHaveLength(0);
    expect(visibleTexts(online([offline])[0]!)).toContain("0 online");
    const live = new Map<string, "online" | "offline">([["eve", "online"]]);
    expect(visibleTexts(online([offline, unknown], live)[0]!)).toContain(
      "1 online",
    );
    live.set("eve", "offline");
    expect(visibleTexts(online([offline, unknown], live)[0]!)).toContain(
      "0 online",
    );
  });

  it("names the sender of an incoming row but not of a system row", () => {
    const row = (message: Message) =>
      visibleTexts(
        render(
          <MessageRenderer
            message={message}
            isOwn={false}
            groupWithPrev={false}
            groupWithNext={false}
          />,
        ).root,
      );
    const fromAlice = { userId: "user-a1", nickname: "Alice" };
    expect(row(makeMsg({ senderId: "user-a1", sender: fromAlice }))).toContain(
      "Alice",
    );
    expect(
      row(
        makeMsg({
          type: "system",
          senderId: "user-a1",
          sender: fromAlice,
          content: "Somebody joined",
        }),
      ),
    ).not.toContain("Alice");
  });

  it("shows a stand-in, never the id, for a sender without a name", () => {
    const shown = visibleTexts(
      render(
        <MessageRenderer
          message={makeMsg({ senderId: "user-7f3a" })}
          isOwn={false}
          groupWithPrev={false}
          groupWithNext={false}
        />,
      ).root,
    );
    expect(shown).toContain("Someone");
    expect(shown.join(" ")).not.toContain("user-7f3a");
  });
});

describe("public exports", () => {
  it("exposes the default modules used by createChatFragment", () => {
    expect(typeof sdk.DefaultChatInput).toBe("function");
    expect(typeof sdk.DefaultChatHeader).toBe("function");
    expect(typeof sdk.DefaultMessageList).toBe("function");
  });
});
