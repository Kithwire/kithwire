import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { CardActionRecord, Message } from "@kithwire/chat-core";
import { ActionCard } from "../components/cards/ActionCard";
import { LinkPreviewCard } from "../components/cards/LinkPreviewCard";
import type { CardRenderProps } from "../components/cards/types";
import { UserNamesContext } from "../providers/user-names";
import { EnglishStringSet } from "../localization/en";
import { byRole, renderedText } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const CARD: Message = {
  id: 42,
  channelId: "ch1",
  senderId: "agent",
  type: "custom",
  customType: "action_card",
  content: "",
  metadata: {},
  clientMsgId: "c42",
  isDeleted: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  sendingStatus: "sent",
};

function props(overrides: Partial<CardRenderProps> = {}): CardRenderProps {
  return {
    message: CARD,
    messageId: 42,
    customType: "action_card",
    metadata: {
      title: "Book a slot",
      body: "Pick one",
      actions: [
        { id: "accept", label: "Accept" },
        { id: "decline", label: "Decline" },
      ],
    },
    content: "",
    actions: [],
    currentUserId: "u1",
    senderIsAgent: false,
    onAction: async () => {},
    ...overrides,
  };
}

const answer = (userId: string): CardActionRecord => ({
  userId,
  action: "accept",
  data: {},
  at: "2026-01-01T00:01:00Z",
});

function render(ui: React.ReactElement) {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(ui);
  });
  return tree;
}

describe("ActionCard", () => {
  it("drops a failed attempt's error once another participant's answer arrives", async () => {
    const failing = () => Promise.reject(new Error("Not connected"));
    const named = (card: React.ReactElement) => (
      <UserNamesContext.Provider
        value={(id) => (id === "u2" ? "Bob" : undefined)}
      >
        {card}
      </UserNamesContext.Provider>
    );
    const tree = render(
      named(<ActionCard {...props({ onAction: failing })} />),
    );
    await act(async () => {
      byRole(tree.root, "button")[0]?.props["onClick"]();
    });
    expect(renderedText(byRole(tree.root, "alert")[0]!)).toContain(
      EnglishStringSet.CARD_ACTION_FAILED,
    );
    expect(byRole(tree.root, "button").map((b) => b.props["disabled"])).toEqual(
      [false, false],
    );
    await act(async () => {
      tree.update(
        named(
          <ActionCard
            {...props({ onAction: failing, actions: [answer("u2")] })}
          />,
        ),
      );
    });
    expect(renderedText(byRole(tree.root, "status")[0]!)).toBe(
      "Bob answered: Accept",
    );
    expect(byRole(tree.root, "alert")).toHaveLength(0);
    expect(byRole(tree.root, "button")).toHaveLength(0);
  });

  it("never shows the id of an answerer it has no name for", () => {
    const tree = render(
      <ActionCard {...props({ actions: [answer("user-7f3a")] })} />,
    );
    expect(renderedText(byRole(tree.root, "status")[0]!)).toBe(
      "Someone answered: Accept",
    );
  });

  it("sets apart another participant named You from the user's own answer", () => {
    const tree = render(
      <UserNamesContext.Provider
        value={(id) => (id === "u2" ? "You" : undefined)}
      >
        <ActionCard {...props({ actions: [answer("u2")] })} />
      </UserNamesContext.Provider>,
    );
    expect(renderedText(byRole(tree.root, "status")[0]!)).toBe(
      "You (another participant) answered: Accept",
    );
  });

  it("marks only the pending action busy while every action waits", async () => {
    let settle!: () => void;
    const pending = () =>
      new Promise<void>((resolve) => {
        settle = resolve;
      });
    const tree = render(<ActionCard {...props({ onAction: pending })} />);
    await act(async () => {
      byRole(tree.root, "button")[1]?.props["onClick"]();
    });
    const buttons = byRole(tree.root, "button");
    expect(buttons.map((b) => renderedText(b))).toEqual([
      "Accept",
      EnglishStringSet.SENDING,
    ]);
    expect(buttons.map((b) => b.props["aria-busy"])).toEqual([undefined, true]);
    expect(buttons.map((b) => b.props["disabled"])).toEqual([true, true]);
    await act(async () => settle());
  });

  it("labels the current user's own answer as You", () => {
    const tree = render(<ActionCard {...props({ actions: [answer("u1")] })} />);
    expect(renderedText(byRole(tree.root, "status")[0]!)).toBe(
      "You answered: Accept",
    );
  });
});

describe("LinkPreviewCard", () => {
  it("links to the page and drops the thumbnail when it fails to load", async () => {
    const tree = render(
      <LinkPreviewCard
        {...props({
          customType: "link_preview",
          metadata: {
            url: "https://example.com/a",
            title: "Example",
            description: "A page",
            imageUrl: "https://example.com/a.png",
          },
        })}
      />,
    );
    const [link] = byRole(tree.root, "link");
    expect(link?.props["href"]).toBe("https://example.com/a");
    expect(renderedText(link!)).toBe("example.comExampleA page");
    expect(tree.root.findAllByType("img")).toHaveLength(1);
    await act(async () => {
      tree.root.findByType("img").props["onError"]();
    });
    expect(tree.root.findAllByType("img")).toHaveLength(0);
  });
});
