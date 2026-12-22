import { Text } from "react-native";
import React, { act } from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { create, type ReactTestRenderer } from "react-test-renderer";
import type { Message } from "@kithwire/chat-core";
import { DefaultMessageList } from "../modules/MessageList";
import { visibleTexts } from "./helpers/queries";

// The package's vitest alias already routes "react-native" to trivial host
// components (see __mocks__/react-native.ts). That FlatList ignores its
// props, so replace it with one that actually invokes `renderItem` and lets
// MessageRenderer (and the Agent extras under it) render for every item.
vi.mock("react-native", async (importOriginal) => {
  const mod = await importOriginal<Record<string, unknown>>();
  const FlatList = (props: Record<string, any>) =>
    React.createElement(
      "FlatList",
      null,
      props.ListHeaderComponent ?? null,
      ...(props.data as unknown[]).map((item, index) =>
        React.createElement(
          React.Fragment,
          { key: props.keyExtractor(item) },
          props.renderItem({ item, index }),
        ),
      ),
    );
  return { ...mod, FlatList };
});

const noop = () => {};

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

function streamPlaceholder(): Message {
  return makeMsg({
    id: 0,
    clientMsgId: "11111111-1111-4111-8111-111111111111",
    content: "",
    sendingStatus: "pending",
    metadata: {
      agent: true,
      stream: {
        reasoning: "Checking the schedule",
        activity: [{ id: "a", label: "Searching slots", status: "running" }],
      },
    },
  });
}

function render(ui: React.ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(ui);
  });
  return renderer;
}

function update(renderer: ReactTestRenderer, ui: React.ReactElement): void {
  act(() => {
    renderer.update(ui);
  });
}

// Host nodes only: findAll also returns the composite component that
// forwarded the same testID, which would double-count.
function countTestId(renderer: ReactTestRenderer, testID: string): number {
  return renderer.root.findAll(
    (n) => typeof n.type === "string" && n.props?.testID === testID,
  ).length;
}

function hasTestId(renderer: ReactTestRenderer, testID: string): boolean {
  return countTestId(renderer, testID) > 0;
}

describe("DefaultMessageList hook order", () => {
  beforeAll(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  it("re-renders loading → loaded without changing the hook count", () => {
    const renderer = render(
      <DefaultMessageList
        messages={[]}
        loading
        currentUserId="u1"
        onLoadMore={noop}
      />,
    );
    expect(hasTestId(renderer, "message-list-loading")).toBe(true);

    const messages = [makeMsg(), makeMsg({ id: 2, clientMsgId: "c2" })];
    expect(() =>
      update(
        renderer,
        <DefaultMessageList
          messages={messages}
          loading={false}
          currentUserId="u1"
          onLoadMore={noop}
        />,
      ),
    ).not.toThrow();

    expect(hasTestId(renderer, "message-list")).toBe(true);
    expect(countTestId(renderer, "message-text")).toBe(2);
  });

  it("re-renders empty → first message and back to empty", () => {
    const renderer = render(
      <DefaultMessageList
        messages={[]}
        loading={false}
        currentUserId="u1"
        onLoadMore={noop}
      />,
    );
    expect(hasTestId(renderer, "message-list-empty")).toBe(true);

    expect(() =>
      update(
        renderer,
        <DefaultMessageList
          messages={[makeMsg()]}
          loading={false}
          currentUserId="u1"
          onLoadMore={noop}
        />,
      ),
    ).not.toThrow();
    expect(hasTestId(renderer, "message-list")).toBe(true);

    expect(() =>
      update(
        renderer,
        <DefaultMessageList
          messages={[]}
          loading={false}
          currentUserId="u1"
          onLoadMore={noop}
        />,
      ),
    ).not.toThrow();
    expect(hasTestId(renderer, "message-list-empty")).toBe(true);
  });

  it("renders a reasoning-only Stream placeholder after loading", () => {
    const renderer = render(
      <DefaultMessageList
        messages={[]}
        loading
        currentUserId="u1"
        onLoadMore={noop}
      />,
    );
    update(
      renderer,
      <DefaultMessageList
        messages={[streamPlaceholder()]}
        loading={false}
        currentUserId="u1"
        agentIds={new Set([streamPlaceholder().senderId])}
        onLoadMore={noop}
      />,
    );
    expect(hasTestId(renderer, "agent-extras")).toBe(true);
    expect(hasTestId(renderer, "stream-affordance")).toBe(true);
    // No text bubble until the first text snapshot.
    expect(countTestId(renderer, "text-bubble")).toBe(0);
  });

  it("uses the custom renderMessage when provided", () => {
    const renderMessage = ({ message }: { message: { content: string } }) => (
      <Text>{`custom:${message.content}`}</Text>
    );
    const renderer = render(
      <DefaultMessageList
        messages={[]}
        loading
        currentUserId="u1"
        onLoadMore={noop}
      />,
    );
    update(
      renderer,
      <DefaultMessageList
        messages={[makeMsg()]}
        loading={false}
        currentUserId="u1"
        onLoadMore={noop}
        renderMessage={renderMessage}
      />,
    );
    expect(
      visibleTexts(renderer.root).filter((text) => text.startsWith("custom:")),
    ).toHaveLength(1);
    expect(countTestId(renderer, "text-bubble")).toBe(0);
  });
});

describe("DefaultMessageList date separators", () => {
  const originalTz = process.env.TZ;
  beforeAll(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  it("keys separators on the local calendar day, not the UTC date", () => {
    // UTC+05:30: 00:30 and 23:30 local on one day straddle a UTC midnight,
    // so a UTC-date key would split them. Expectations use toDateString,
    // the same local-day key core's message-grouping uses, so the test holds
    // in any zone.
    process.env.TZ = "Asia/Kolkata";
    try {
      const times = [
        new Date(2026, 0, 1, 0, 30).toISOString(),
        new Date(2026, 0, 1, 23, 30).toISOString(),
        new Date(2026, 0, 2, 9, 0).toISOString(),
      ];
      const messages = times.map((createdAt, i) =>
        makeMsg({ id: i + 1, clientMsgId: `c${i + 1}`, createdAt }),
      );
      const expected = new Set(times.map((t) => new Date(t).toDateString()))
        .size;
      expect(expected).toBe(2);
      const renderer = render(
        <DefaultMessageList
          messages={messages}
          loading={false}
          currentUserId="u1"
          onLoadMore={noop}
        />,
      );
      expect(countTestId(renderer, "date-separator")).toBe(expected);
      expect(countTestId(renderer, "message-text")).toBe(3);
      act(() => renderer.unmount());
    } finally {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }
  });
});
