import type React from "react";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { CardActionRecord, Message } from "@kithwire/chat-core";
import { ActionCard } from "../components/cards/ActionCard";
import { LinkPreviewCard } from "../components/cards/LinkPreviewCard";
import type { CardRenderProps } from "../components/cards/types";
import { EnglishStringSet } from "../localization/en";
import { UserNamesContext } from "../providers/user-names";
import {
  byRole,
  flatStyle,
  hostNodes,
  isHost,
  visibleTexts,
} from "./helpers/queries";
import { ThemeProvider } from "../providers/ThemeProvider";
import { createStandardTheme, StandardThemes } from "../theme/standard";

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
      title: "Refund",
      body: "Tomorrow at 10:00?",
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

async function render(ui: React.ReactElement) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(ui);
  });
  return tree;
}

describe("ActionCard", () => {
  it("separates host action colors and pill radius from outgoing messages", async () => {
    const theme = createStandardTheme({
      overrides: {
        palette: { action: "#123456", actionText: "#FCFAFE" },
        radius: { pill: 9 },
      },
    });
    const tree = await render(
      <ThemeProvider theme={theme}>
        <ActionCard {...props()} />
      </ThemeProvider>,
    );
    const [primary, secondary] = byRole(tree.root, "button");
    expect(flatStyle(primary?.props["style"])).toMatchObject({
      backgroundColor: theme.palette.action,
      borderRadius: 9,
    });
    expect(
      flatStyle(primary?.findAll((n) => isHost(n, "Text"))[0]?.props["style"])[
        "color"
      ],
    ).toBe(theme.palette.actionText);
    expect(flatStyle(secondary?.props["style"])).toMatchObject({
      backgroundColor: theme.palette.bubbleIncoming,
      borderRadius: 9,
    });
    expect(theme.palette.bubbleOutgoing).toBe(
      StandardThemes.light.palette.bubbleOutgoing,
    );
  });

  it("drops a failed attempt's error once another participant's answer arrives", async () => {
    const failing = () => Promise.reject(new Error("Not connected"));
    const named = (card: React.ReactElement) => (
      <UserNamesContext.Provider
        value={(id) => (id === "u2" ? "Bob" : undefined)}
      >
        {card}
      </UserNamesContext.Provider>
    );
    const tree = await render(
      named(<ActionCard {...props({ onAction: failing })} />),
    );
    await act(async () => {
      await byRole(tree.root, "button")[0]?.props["onPress"]();
    });
    expect(visibleTexts(tree.root)).toContain(
      EnglishStringSet.CARD_ACTION_FAILED,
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
    expect(visibleTexts(tree.root)).toContain("Bob answered: Accept");
    expect(visibleTexts(tree.root)).not.toContain(
      EnglishStringSet.CARD_ACTION_FAILED,
    );
    expect(byRole(tree.root, "button")).toHaveLength(0);
  });

  it("never shows the id of an answerer it has no name for", async () => {
    const tree = await render(
      <ActionCard {...props({ actions: [answer("user-7f3a")] })} />,
    );
    expect(visibleTexts(tree.root)).toContain("Someone answered: Accept");
  });

  it("sets apart another participant named You from the user's own answer", async () => {
    const tree = await render(
      <UserNamesContext.Provider
        value={(id) => (id === "u2" ? "You" : undefined)}
      >
        <ActionCard {...props({ actions: [answer("u2")] })} />
      </UserNamesContext.Provider>,
    );
    expect(visibleTexts(tree.root)).toContain(
      "You (another participant) answered: Accept",
    );
  });

  it("keeps a pending action opaque, busy and muted, with every action's boundary drawn", async () => {
    const tree = await render(
      <ActionCard {...props({ onAction: () => new Promise(() => {}) })} />,
    );
    await act(async () => {
      byRole(tree.root, "button")[1]?.props["onPress"]();
    });
    const palette = StandardThemes.light.palette;
    const [accept, decline] = byRole(tree.root, "button");
    const style = (node: typeof accept) => flatStyle(node?.props["style"]);
    const textColor = (node: typeof accept) =>
      flatStyle(node?.findAll((n) => isHost(n, "Text"))[0]?.props["style"])[
        "color"
      ];
    expect(visibleTexts(decline!)).toEqual([EnglishStringSet.SENDING]);
    expect(decline?.props["accessibilityState"]).toMatchObject({
      busy: true,
      disabled: true,
    });
    for (const button of [accept, decline]) {
      expect(style(button)["opacity"]).toBeUndefined();
      expect(style(button)["backgroundColor"]).toBe(palette.bubbleIncoming);
      expect(style(button)["borderColor"]).toBe(palette.controlBorder);
      expect(textColor(button)).toBe(palette.textMuted);
    }
  });

  it("labels the current user's own answer as You", async () => {
    const tree = await render(
      <ActionCard {...props({ actions: [answer("u1")] })} />,
    );
    expect(visibleTexts(tree.root)).toContain("You answered: Accept");
  });
});

describe("LinkPreviewCard", () => {
  it("renders the preview and drops the thumbnail when it fails to load", async () => {
    const tree = await render(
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
    const images = () =>
      hostNodes(tree.root).filter((node) => isHost(node, "Image"));
    expect(visibleTexts(tree.root)).toEqual([
      "example.com",
      "Example",
      "A page",
    ]);
    expect(images()).toHaveLength(1);
    await act(async () => {
      images()[0]?.props["onError"]();
    });
    expect(images()).toHaveLength(0);
  });
});
