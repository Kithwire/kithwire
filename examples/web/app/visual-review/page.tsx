"use client";

import { useEffect, useState } from "react";
import {
  ActionCard,
  createStandardTheme,
  ChatUI,
  MessageContent,
  LinkPreviewCard,
  MessageInput,
  PlaceholderEmpty,
  PlaceholderLoading,
} from "@kithwire/chat-react";
import type { Message, Channel } from "@kithwire/chat-core";
import palette from "../../../../docs/design/theme-palettes.json";

const base: Message = {
  id: 52,
  channelId: "review",
  senderId: "alice",
  type: "text",
  content: "A message that stays readable at larger text sizes.",
  metadata: {},
  clientMsgId: "review",
  isDeleted: false,
  createdAt: "2026-09-25T10:41:00Z",
  updatedAt: "2026-09-25T10:41:00Z",
  sendingStatus: "sent",
  sender: { userId: "alice", nickname: "Alice" },
};
const metadata = {
  title: "Reserve a table?",
  body: "We can book for 12:30, or decide after the walk.",
  actions: [
    { id: "book", label: "Book a table" },
    { id: "later", label: "Decide later" },
  ],
};
const props = {
  message: base,
  messageId: base.id,
  customType: "action",
  metadata,
  content: "",
  currentUserId: "bob",
  senderIsAgent: false,
  onAction: async () => {},
  actions: [],
};
const channel: Channel = {
  id: "review",
  type: "group",
  status: "active",
  metadata: { name: "Friday plans" },
  participants: [],
  createdAt: base.createdAt,
  updatedAt: base.createdAt,
  unreadCount: 0,
};
function CardState({ fail = false }: { fail?: boolean }) {
  const [actions, setActions] = useState<
    | typeof props.actions
    | { userId: string; action: string; data: {}; at: string }[]
  >([]);
  return (
    <ActionCard
      {...props}
      actions={actions}
      onAction={async (action) => {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        if (fail) throw new Error("Connection lost. Try again.");
        setActions([{ userId: "bob", action, data: {}, at: base.createdAt }]);
      }}
    />
  );
}
export default function VisualReview() {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const [dark, setDark] = useState(false);
  const [large, setLarge] = useState(false);
  const appearance = dark ? "dark" : "light";
  // These standalone fixtures have no chat provider. The attachment dialog
  // renders in a portal on the body and needs the same theme as the page.
  useEffect(() => {
    const { dataset } = document.body;
    const previous = dataset.kithwireAppearance;
    dataset.kithwireAppearance = appearance;
    return () => {
      if (previous === undefined) delete dataset.kithwireAppearance;
      else dataset.kithwireAppearance = previous;
    };
  }, [appearance]);
  const p = palette.palettes[appearance];
  const theme = createStandardTheme({ appearance }) as React.CSSProperties;
  const states = [
    ["Text", <MessageContent message={base} isOwn={false} />],
    [
      "Long / localized",
      <MessageContent
        message={{
          ...base,
          content:
            "यह संदेश बड़े अक्षरों में भी पढ़ने योग्य होना चाहिए। A deliberately long filename-and-localized-content review with no clipping.",
        }}
        isOwn={false}
      />,
    ],
    [
      "Deleted",
      <MessageContent message={{ ...base, isDeleted: true }} isOwn={false} />,
    ],
    [
      "Image",
      <MessageContent
        isOwn={false}
        message={{
          ...base,
          type: "file",
          content: "",
          attachments: [
            {
              id: 1,
              storageKey: "trail",
              fileName: "Trail.png",
              mimeType: "image/png",
              fileSize: 1536,
              url: `${origin}/kithwire-visual-fixture.png`,
            },
          ],
        }}
      />,
    ],
    [
      "Unavailable file",
      <MessageContent
        isOwn={false}
        message={{ ...base, type: "file", content: "", attachments: [] }}
      />,
    ],
    [
      "Broken preview / retry",
      <MessageContent
        isOwn={false}
        message={{
          ...base,
          type: "file",
          content: "",
          attachments: [
            {
              id: 2,
              storageKey: "missing",
              fileName: "Unavailable.png",
              mimeType: "image/png",
              fileSize: 500,
              url: "data:image/png;base64,broken",
            },
          ],
        }}
      />,
    ],
    [
      "Long filename",
      <MessageContent
        isOwn={false}
        message={{
          ...base,
          type: "file",
          content: "",
          attachments: [
            {
              id: 3,
              storageKey: "pdf",
              fileName:
                "Friday-trail-and-meeting-details-translated-for-all-participants-final.pdf",
              mimeType: "application/pdf",
              fileSize: 248000,
            },
          ],
        }}
      />,
    ],
    ["Action / pending / completed", <CardState />],
    ["Action error / retry", <CardState fail />],
    [
      "Completed",
      <ActionCard
        {...props}
        actions={[
          { userId: "bob", action: "book", data: {}, at: base.createdAt },
        ]}
      />,
    ],
    [
      "Link fallback",
      <LinkPreviewCard
        {...props}
        metadata={{
          url: "https://example.com/trail",
          title: "The lakeside trail",
          description: "A concise preview without a supplied thumbnail.",
        }}
      />,
    ],
    [
      "Agent disclosure",
      <MessageContent
        message={{
          ...base,
          metadata: {
            agent: true,
            reasoning: "Reviewing the route and the proposed timing.",
            activity: [{ id: "a", label: "Route reviewed", status: "done" }],
          },
        }}
        isOwn={false}
        senderIsAgent
      />,
    ],
    ["Empty", <PlaceholderEmpty />],
    ["Loading", <PlaceholderLoading />],
    ["Composer / keyboard focus", <MessageInput onSend={() => {}} />],
  ] as const;
  return (
    <main
      data-kithwire-appearance={appearance}
      style={{
        ...theme,
        padding: 24,
        background: p.canvas,
        color: p.text,
        minHeight: "100vh",
        fontSize: 16,
        zoom: large ? 1.5 : 1,
      }}
    >
      <h1 style={{ overflowWrap: "anywhere" }}>Component state review</h1>
      <p>Rendered SDK components · interactive states are local fixtures</p>
      <div className="review-toolbar">
        <button onClick={() => setDark(!dark)} aria-pressed={dark}>
          Dark mode
        </button>
        <button onClick={() => setLarge(!large)} aria-pressed={large}>
          Large text
        </button>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns:
            "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
          gap: 24,
        }}
      >
        {states.map(([name, content]) => (
          <section key={`${name}-${origin}`} style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: 14, color: p.muted }}>{name}</h2>
            {content}
          </section>
        ))}
      </div>
      <h2>Grouped messages, failure, and reply</h2>
      <div style={{ height: 560, maxWidth: 720 }}>
        <ChatUI
          channel={channel}
          currentUserId="bob"
          loading={false}
          connectionState="connected"
          onSend={() => {}}
          onLoadMore={() => {}}
          messages={[
            base,
            {
              ...base,
              id: 53,
              clientMsgId: "two",
              content: "A second message, same sender and group.",
            },
            {
              ...base,
              id: 54,
              clientMsgId: "failed",
              senderId: "bob",
              content: "Could not send this message.",
              sendingStatus: "failed",
            },
            {
              ...base,
              id: 55,
              clientMsgId: "edited",
              updatedAt: "2026-09-25T10:42:00Z",
              content: "This message was edited.",
            },
            {
              ...base,
              id: 56,
              clientMsgId: "reply",
              parentId: 52,
              content: "A reply retains its own boundary.",
            },
          ]}
        />
      </div>
    </main>
  );
}
