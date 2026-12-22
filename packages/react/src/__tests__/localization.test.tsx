import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it } from "vitest";
import {
  CardActionError,
  type Channel,
  type Message,
} from "@kithwire/chat-core";
import { FakeChatClient } from "@kithwire/chat-core/testing";
import {
  AGENT_REASONING_KEY,
  buildAgentRenderProps,
} from "../components/cards/agent-renderers";
import { ActionCard } from "../components/cards/ActionCard";
import { ChatHeader } from "../components/ChatHeader/index";
import { MessageRow } from "../components/ChatUI/MessageRow";
import { ConnectionStatus } from "../components/ConnectionStatus/index";
import { FileViewer } from "../components/FileViewer";
import { AttachmentMessage } from "../components/MessageContent/AttachmentMessage";
import { ReasoningPanel } from "../components/MessageContent/ReasoningPanel";
import { TextMessage } from "../components/MessageContent/TextMessage";
import { PlaceholderLoading } from "../components/PlaceHolder";
import { TypingIndicatorBubble } from "../components/TypingIndicatorBubble";
import { UnreadCount } from "../components/UnreadCount";
import { LocalizationProvider } from "../localization/provider";
import { KithwireChatProvider } from "../providers/KithwireChatProvider";
import type { ChatStringSet } from "../localization/types";
import { byRole, renderedText } from "./helpers/queries";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const french: Partial<ChatStringSet> = {
  CONNECTION_UNAUTHORIZED: "Session terminée",
  LOADING: "Chargement",
  BACK: "Retour",
  CHANNEL_ACTIONS: "Actions du salon",
  PARTICIPANT_COUNT: (count) => `${count} membres`,
  NEW_MESSAGES: (count) => `${count} nouveaux`,
  CARD_ACTION_NOT_SENT: "Carte en cours d'envoi",
  CARD_ACTION_FAILED: "Action refusée",
};

const inFrench = (ui: React.ReactElement) =>
  renderToStaticMarkup(
    <LocalizationProvider strings={french}>{ui}</LocalizationProvider>,
  );

const channel: Channel = {
  id: "ch1",
  type: "support",
  status: "active",
  participants: [],
  metadata: { name: "Desk" },
  createdAt: "",
  updatedAt: "",
  unreadCount: 0,
};

const card: Message = {
  id: 0,
  channelId: "ch1",
  senderId: "agent",
  type: "custom",
  customType: "action_card",
  content: "Pick",
  metadata: { actions: [{ id: "yes", label: "Yes" }] },
  clientMsgId: "c1",
  isDeleted: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  sendingStatus: "pending",
};

async function pressFailingAction(error: Error) {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <LocalizationProvider strings={french}>
        <ActionCard
          message={card}
          messageId={0}
          customType="action_card"
          metadata={card.metadata}
          content={card.content}
          actions={[]}
          senderIsAgent={false}
          onAction={() => Promise.reject(error)}
        />
      </LocalizationProvider>,
    );
  });
  await act(async () => {
    byRole(tree.root, "button")[0]?.props["onClick"]();
  });
  return renderedText(byRole(tree.root, "alert")[0]!);
}

describe("web strings come from the string set", () => {
  it("names connection states, loading, header controls and unread counts", () => {
    expect(inFrench(<ConnectionStatus state="unauthorized" />)).toContain(
      "Session terminée",
    );
    expect(inFrench(<PlaceholderLoading />)).toContain("Chargement");
    const header = inFrench(
      <ChatHeader
        channel={channel}
        onBackClick={() => {}}
        onHeaderActionClick={() => {}}
      />,
    );
    expect(header).toContain('aria-label="Retour"');
    expect(header).toContain('aria-label="Actions du salon"');
    expect(header).toContain("0 membres");
    expect(inFrench(<UnreadCount count={3} onClick={() => {}} />)).toContain(
      "3 nouveaux",
    );
  });

  it("explains a refused card action in the host's language", async () => {
    expect(await pressFailingAction(new CardActionError("not_sent"))).toContain(
      "Carte en cours d'envoi",
    );
    expect(
      await pressFailingAction(new Error("Card action timeout")),
    ).toContain("Action refusée");
  });
});

// Text the SDK puts together from parts (a name and a verb, a time and a
// status) is composed by the string set, so a language orders it itself.
const composed: Partial<ChatStringSet> = {
  UNKNOWN_USER: "Quelqu'un",
  SENT: "Envoyé",
  MESSAGE_STATUS: (_time, status) => `Statut : ${status}`,
  ANSWERED: (who, choice) => `« ${choice} », choisi par ${who}`,
  OPEN_FILE: "Ouvrir",
  ATTACHMENT_ACTION: (action, fileName) => `${fileName} — ${action}`,
  FILE_DETAILS: (type, bytes) => `${type}, ${bytes} octets`,
  DOWNLOAD: (fileName) => `Télécharger ${fileName}`,
  REASONING_LABEL: "Raisonnement",
  REASONING_IN_PROGRESS: "Raisonnement en cours",
  TYPING_INDICATOR: (names, count) =>
    `${names.join(" et ")} (${count}) écrivent`,
};

function mountComposed(ui: React.ReactElement) {
  const client = new FakeChatClient();
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <KithwireChatProvider
        client={client}
        userId="u1"
        strings={composed}
        resolveUserName={(id) => (id === "u2" ? "Bob" : undefined)}
      >
        {ui}
      </KithwireChatProvider>,
    );
  });
  return tree;
}

const byTestId = (tree: ReactTestRenderer, id: string) =>
  tree.root.find(
    (node) => typeof node.type === "string" && node.props["data-testid"] === id,
  );

const receipt: Message = {
  ...card,
  id: 7,
  senderId: "u2",
  type: "file",
  customType: undefined,
  content: "",
  metadata: {},
  sendingStatus: "sent",
  attachments: [
    {
      id: 1,
      storageKey: "receipt",
      fileName: "receipt.pdf",
      mimeType: "application/pdf",
      fileSize: 2048,
      url: "https://cdn.example/receipt.pdf",
    },
  ],
};

describe("composed text and accessible names come from the string set", () => {
  it("words an own message's time and status", () => {
    const tree = mountComposed(
      <MessageRow
        message={{
          ...card,
          type: "text",
          senderId: "u1",
          sendingStatus: "sent",
        }}
        isOwn
        senderIsAgent={false}
        groupWithPrev={false}
        groupWithNext={false}
      />,
    );
    expect(renderedText(byTestId(tree, "message-status"))).toBe(
      "Statut : Envoyé",
    );
  });

  it("words who answered an action card, never by id", () => {
    const tree = mountComposed(
      <ActionCard
        message={card}
        messageId={1}
        customType="action_card"
        metadata={card.metadata}
        content={card.content}
        actions={[
          { userId: "user-7f3a", action: "yes", data: {}, at: card.createdAt },
        ]}
        senderIsAgent={false}
        onAction={() => Promise.resolve()}
      />,
    );
    expect(renderedText(byRole(tree.root, "status")[0]!)).toBe(
      "« Yes », choisi par Quelqu'un",
    );
  });

  it("names an attachment's button and details", () => {
    const tree = mountComposed(<AttachmentMessage message={receipt} />);
    const tile = byRole(tree.root, "button")[0]!;
    expect(tile.props["aria-label"]).toBe("receipt.pdf — Ouvrir");
    expect(renderedText(tile)).toContain("PDF, 2048 octets");
  });

  it("words the viewer's download link", () => {
    const html = renderToStaticMarkup(
      <LocalizationProvider strings={composed}>
        <FileViewer
          open
          url="https://cdn.example/receipt.pdf"
          fileName="receipt.pdf"
          mimeType="application/pdf"
          onClose={() => {}}
        />
      </LocalizationProvider>,
    );
    expect(html).toContain("Télécharger receipt.pdf");
    expect(html).not.toContain("Open / download");
  });

  it("labels reasoning while the Agent is still reasoning, and after", () => {
    const panel = (streaming: boolean) =>
      inComposed(
        <ReasoningPanel
          {...buildAgentRenderProps(card, AGENT_REASONING_KEY, {
            reasoning: "Checking the order status",
            streaming,
          })}
        />,
      );
    expect(panel(true)).toContain("Raisonnement en cours");
    expect(panel(true)).not.toContain("…");
    expect(panel(false)).toContain("Raisonnement<");
  });

  it("names who is typing from the host's names and counts the rest, never by id", () => {
    const tree = mountComposed(
      <TypingIndicatorBubble userIds={["u2", "user-7f3a"]} />,
    );
    expect(renderedText(byTestId(tree, "typing-indicator"))).toBe(
      "Bob (2) écrivent",
    );
  });

  it("keeps a live message's cursor out of what a screen reader reads", () => {
    const tree = mountComposed(
      <TextMessage
        message={{
          ...card,
          type: "text",
          content: "Hello",
          metadata: { stream: { text: "Hello" } },
        }}
        isOwn={false}
      />,
    );
    expect(byTestId(tree, "stream-cursor").props["aria-hidden"]).toBe("true");
  });
});

function inComposed(ui: React.ReactElement) {
  return renderToStaticMarkup(
    <LocalizationProvider strings={composed}>{ui}</LocalizationProvider>,
  );
}
