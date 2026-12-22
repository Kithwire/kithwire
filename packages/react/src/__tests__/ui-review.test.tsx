import type React from "react";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it } from "vitest";
import type { Channel, Message } from "@kithwire/chat-core";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import { Avatar } from "../components/Avatar";
import { ChatUI } from "../components/ChatUI";
import { ActivityList } from "../components/MessageContent/ActivityList";
import { AttachmentMessage } from "../components/MessageContent/AttachmentMessage";
import { LinkPreviewCard } from "../components/cards/LinkPreviewCard";
import { MessageInput } from "../components/MessageInput";
import { KithwireIcon } from "../components/KithwireIcon";
import type { AgentRenderProps } from "../components/cards/agent-renderers";
import type { CardRenderProps } from "../components/cards/types";
import { EnglishStringSet } from "../localization/en";
import { LocalizationProvider } from "../localization/provider";

async function renderRoot(
  props: Partial<React.ComponentProps<typeof KithwireChatProvider>>,
) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <KithwireChatProvider
        client={new FakeChatClient("bob")}
        userId="bob"
        {...props}
      >
        <span>Conversation</span>
      </KithwireChatProvider>,
    );
  });
  const root = tree.root.findByProps({ "data-testid": "kithwire-chat-root" });
  const appearance = root.props["data-kithwire-appearance"] as
    | string
    | undefined;
  await act(async () => tree.unmount());
  return appearance;
}

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: "c",
    senderId: "alice",
    type: "text",
    content: "Hello",
    metadata: {},
    clientMsgId: "m1",
    isDeleted: false,
    createdAt: "2026-09-19T10:00:00.000Z",
    updatedAt: "2026-09-19T10:00:00.000Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

const channel: Channel = {
  id: "c",
  type: "support",
  status: "active",
  participants: [],
  metadata: {},
  createdAt: "2026-09-19T00:00:00.000Z",
  updatedAt: "2026-09-19T00:00:00.000Z",
  unreadCount: 0,
};

function renderChat(messages: Message[], currentUserId = "bob") {
  return renderToStaticMarkup(
    <ChatUI
      channel={channel}
      messages={messages}
      loading={false}
      currentUserId={currentUserId}
      connectionState="connected"
      onSend={() => {}}
      onLoadMore={() => {}}
    />,
  );
}

function count(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

function activityProps(
  activity: NonNullable<AgentRenderProps["metadata"]["activity"]>,
): AgentRenderProps {
  return {
    message: makeMsg({ metadata: { agent: true } }),
    messageId: 1,
    customType: "agent.activity",
    content: "",
    actions: [],
    onAction: () => Promise.resolve(),
    streaming: false,
    metadata: { streaming: false, activity },
  } as unknown as AgentRenderProps;
}

describe("KithwireChatProvider appearance", () => {
  it("stamps no appearance without the prop, so the root inherits host tokens", async () => {
    // Unstamped, the root takes host --color-kithwire-* values, which default to
    // the light palette, and never follows the OS dark scheme.
    expect(await renderRoot({})).toBeUndefined();
  });

  it("stamps the appearance it is given", async () => {
    expect(await renderRoot({ appearance: "dark" })).toBe("dark");
    expect(await renderRoot({ appearance: "light" })).toBe("light");
    expect(await renderRoot({ appearance: "system" })).toBe("system");
  });
});

describe("Avatar", () => {
  it("uses two word initials and preserves supplementary characters", () => {
    expect(
      renderToStaticMarkup(<Avatar name="  josé  ramos chen " />),
    ).toContain(">JR<");
    expect(renderToStaticMarkup(<Avatar name="🦊 fox" />)).toContain(">🦊F<");
  });
});

describe("ChatUI rows", () => {
  it("separates dates on the local calendar day", () => {
    const late = "2026-09-19T23:59:00.000Z";
    const early = "2026-09-20T00:01:00.000Z";
    const html = renderChat([
      makeMsg({ id: 1, clientMsgId: "a", createdAt: late, updatedAt: late }),
      makeMsg({ id: 2, clientMsgId: "b", createdAt: early, updatedAt: early }),
    ]);
    const expected =
      new Date(late).toDateString() === new Date(early).toDateString() ? 1 : 2;
    expect(count(html, 'data-testid="date-separator"')).toBe(expected);
  });

  it("keeps UTC-midnight neighbours under one separator east of UTC", () => {
    const previous = process.env.TZ;
    process.env.TZ = "Asia/Kolkata";
    try {
      const late = "2026-09-19T23:59:00.000Z";
      const early = "2026-09-20T00:01:00.000Z";
      // Both are 20 Sep in IST; a UTC date slice would split them.
      expect(new Date(late).toDateString()).toBe(
        new Date(early).toDateString(),
      );
      const html = renderChat([
        makeMsg({ id: 1, clientMsgId: "a", createdAt: late, updatedAt: late }),
        makeMsg({
          id: 2,
          clientMsgId: "b",
          createdAt: early,
          updatedAt: early,
        }),
      ]);
      expect(count(html, 'data-testid="date-separator"')).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it("shows Edited only for confirmed messages whose timestamps differ", () => {
    const edited = renderChat([
      makeMsg({ updatedAt: "2026-09-19T10:05:00.000Z" }),
    ]);
    expect(edited).toContain(EnglishStringSet.EDITED);

    const pending = renderChat([
      makeMsg({
        id: 0,
        senderId: "bob",
        sendingStatus: "pending",
        createdAt: "2026-09-19T10:00:00.000Z",
        updatedAt: "2026-09-19T10:00:00.001Z",
      }),
    ]);
    expect(pending).not.toContain(EnglishStringSet.EDITED);

    const unchanged = renderChat([makeMsg()]);
    expect(unchanged).not.toContain(EnglishStringSet.EDITED);
  });

  it("marks group starts and shows one avatar at the end of an incoming group", () => {
    const html = renderChat([
      makeMsg({ id: 1, clientMsgId: "a" }),
      makeMsg({
        id: 2,
        clientMsgId: "b",
        createdAt: "2026-09-19T10:01:00.000Z",
        updatedAt: "2026-09-19T10:01:00.000Z",
      }),
      makeMsg({
        id: 3,
        clientMsgId: "c",
        senderId: "bob",
        createdAt: "2026-09-19T10:02:00.000Z",
        updatedAt: "2026-09-19T10:02:00.000Z",
      }),
    ]);
    expect(count(html, 'data-group-start="true"')).toBe(2);
    expect(count(html, 'data-group-start="false"')).toBe(1);
    // Alice's two grouped messages share a single avatar on the group's last
    // row; Bob's own message has none.
    const rows = html.split('data-testid="message-row"').slice(1);
    expect(rows.map((row) => row.includes('data-testid="avatar"'))).toEqual([
      false,
      true,
      false,
    ]);
  });
});

describe("ActivityList", () => {
  it("announces localized status names with distinct pending and running glyphs", () => {
    const html = renderToStaticMarkup(
      <ActivityList
        {...activityProps([
          { id: "a", label: "Queue", status: "pending" },
          { id: "b", label: "Search", status: "running" },
          { id: "c", label: "Plan", status: "done" },
          { id: "d", label: "Book", status: "error" },
        ])}
      />,
    );
    for (const label of [
      EnglishStringSet.ACTIVITY_STATUS_PENDING,
      EnglishStringSet.ACTIVITY_STATUS_RUNNING,
      EnglishStringSet.ACTIVITY_STATUS_DONE,
      EnglishStringSet.ACTIVITY_STATUS_ERROR,
    ])
      expect(html).toContain(`role="img" aria-label="${label}"`);
    expect(html).not.toContain('aria-label="running"');
    expect(html).not.toContain("<details");
    expect(renderToStaticMarkup(<KithwireIcon name="pending" />)).not.toBe(
      renderToStaticMarkup(<KithwireIcon name="running" />),
    );
  });

  it("uses localized status overrides", () => {
    const html = renderToStaticMarkup(
      <LocalizationProvider strings={{ ACTIVITY_STATUS_RUNNING: "En cours" }}>
        <ActivityList
          {...activityProps([{ id: "a", label: "Go", status: "running" }])}
        />
      </LocalizationProvider>,
    );
    expect(html).toContain('aria-label="En cours"');
  });

  it("collapses into a native disclosure with a step count when all done", () => {
    const html = renderToStaticMarkup(
      <ActivityList
        {...activityProps([
          { id: "a", label: "Plan", status: "done" },
          { id: "b", label: "Book", status: "done" },
        ])}
      />,
    );
    expect(html).toContain("<details");
    expect(html).toMatch(/<summary>.*2 steps completed<\/summary>/);
    expect(EnglishStringSet.ACTIVITY_COMPLETE(1)).toBe("1 step completed");
  });
});

describe("accessible names", () => {
  it("renders a link preview as an anchor labelled with its hostname", () => {
    const html = renderToStaticMarkup(
      <LinkPreviewCard
        {...({
          metadata: { title: "Docs", url: "https://docs.example.com/path?q=1" },
        } as unknown as CardRenderProps)}
      />,
    );
    expect(html).toMatch(
      /^<a [^>]*href="https:\/\/docs.example.com\/path\?q=1"/,
    );
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(">docs.example.com</span>");
  });

  it("labels the composer textarea and send button", () => {
    const html = renderToStaticMarkup(<MessageInput onSend={() => {}} />);
    expect(html).toContain(
      `<textarea aria-label="${EnglishStringSet.MESSAGE_INPUT_PLACEHOLDER}"`,
    );
    expect(html).toContain(`aria-label="${EnglishStringSet.SEND_BUTTON}"`);
  });

  it("names an attachment control and exposes an idle busy state", () => {
    const html = renderToStaticMarkup(
      <AttachmentMessage
        message={makeMsg({
          type: "file",
          content: "",
          attachments: [
            {
              id: 1,
              storageKey: "pdf",
              fileName: "notes.pdf",
              mimeType: "application/pdf",
              fileSize: 1234,
              url: "https://example.com/notes.pdf",
            },
          ],
        })}
      />,
    );
    expect(html).toContain('aria-busy="false"');
    expect(html).toContain('aria-label="Open file: notes.pdf"');
  });
});
