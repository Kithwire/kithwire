import type React from "react";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it } from "vitest";
import {
  CardActionError,
  type Channel,
  type Message,
} from "@kithwire/chat-core";
import { ActionCard } from "../components/cards/ActionCard";
import { DefaultChatHeader } from "../modules/Header";
import { DefaultMessageList } from "../modules/MessageList";
import { LocalizationProvider } from "../localization/provider";
import type { ChatStringSet } from "../localization/types";
import { byRole, visibleTexts } from "./helpers/queries";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const french: Partial<ChatStringSet> = {
  LOADING: "Chargement",
  ONLINE_COUNT: (count) => `${count} en ligne`,
  CARD_ACTION_NOT_SENT: "Carte en cours d'envoi",
  CARD_ACTION_FAILED: "Action refusée",
};

function inFrench(ui: React.ReactElement) {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <LocalizationProvider strings={french}>{ui}</LocalizationProvider>,
    );
  });
  return tree;
}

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
  const tree = inFrench(
    <ActionCard
      message={card}
      messageId={0}
      customType="action_card"
      metadata={card.metadata}
      content={card.content}
      actions={[]}
      senderIsAgent={false}
      onAction={() => Promise.reject(error)}
    />,
  );
  await act(async () => {
    await byRole(tree.root, "button")[0]?.props["onPress"]();
  });
  return visibleTexts(tree.root);
}

describe("native strings come from the string set", () => {
  it("names the loading list and the online count", () => {
    const list = inFrench(
      <DefaultMessageList
        messages={[]}
        loading
        currentUserId="u1"
        onLoadMore={() => {}}
      />,
    );
    expect(visibleTexts(list.root)).toEqual(["Chargement"]);
    const channel: Channel = {
      id: "ch1",
      type: "support",
      status: "active",
      participants: [
        {
          userId: "bob",
          role: "member",
          joinedAt: "",
          metadata: {},
          isAgent: false,
          isOnline: false,
          presenceKnown: true,
        },
      ],
      metadata: { name: "Desk" },
      createdAt: "",
      updatedAt: "",
      unreadCount: 0,
    };
    const header = inFrench(<DefaultChatHeader channel={channel} />);
    expect(visibleTexts(header.root)).toContain("0 en ligne");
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
