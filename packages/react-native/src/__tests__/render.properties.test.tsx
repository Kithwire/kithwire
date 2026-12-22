import { isHttpUrl, type Message } from "@kithwire/chat-core";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import { arbitraryMessageList } from "@kithwire/chat-core/testing/arbitraries";
import fc from "fast-check";
import React, { act } from "react";
import { Linking } from "react-native";
import { create, type ReactTestInstance } from "react-test-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CardRegistry } from "../components/cards/CardRegistry";
import { builtinCardRenderers } from "../components/cards/builtins";
import { CardRegistryContext } from "../components/cards/card-registry-context";
import { iconAssets } from "../components/icons/assets";
import { DefaultMessageList } from "../modules/MessageList";

// The shared react-native mock's FlatList ignores its props; render every row.
vi.mock("react-native", async (importOriginal) => {
  const mod = await importOriginal<Record<string, unknown>>();
  const FlatList = (props: Record<string, any>) =>
    React.createElement(
      "FlatList",
      null,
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

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(() => vi.restoreAllMocks());

const registry = CardRegistry.fromMap(builtinCardRenderers);
/** The SDK's own bundled icons are the only non-http(s) sources allowed. */
const bundledIcons = new Set<unknown>(Object.values(iconAssets));
const agentIds = new Set(["agent"]);

/** Every URL a rendered element would load. */
function sourcesIn(root: ReactTestInstance): unknown[] {
  return root
    .findAll((node) => typeof node.type === "string")
    .flatMap((node) => {
      const { source, uri, href } = node.props as Record<string, unknown>;
      const fromSource =
        typeof source === "object" && source !== null && "uri" in source
          ? [(source as { uri: unknown }).uri]
          : [];
      return [...fromSource, uri, href].filter((value) => value !== undefined);
    });
}

async function renderList(messages: Message[], currentUserId: string) {
  const warnings: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    const warning = args.map(String).join(" ");
    // The harness itself, not the code under test.
    if (!warning.includes("react-test-renderer is deprecated"))
      warnings.push(warning);
  });
  const opened: string[] = [];
  vi.spyOn(Linking, "openURL").mockImplementation(async (url: string) => {
    opened.push(url);
  });
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(
      <CardRegistryContext.Provider value={registry}>
        <DefaultMessageList
          messages={messages}
          loading={false}
          onLoadMore={() => {}}
          currentUserId={currentUserId}
          agentIds={agentIds}
        />
      </CardRegistryContext.Provider>,
    );
  });
  // Press every link-like control; only http(s) may reach the OS.
  for (const node of renderer.root.findAll(
    (candidate) =>
      String(candidate.type) === "Pressable" &&
      typeof candidate.props.onPress === "function" &&
      candidate.props.accessibilityRole === "link",
  ))
    await act(async () => node.props.onPress());
  const sources = sourcesIn(renderer.root);
  act(() => renderer.unmount());
  return { warnings, sources, opened };
}

describe("React Native rendering of arbitrary messages", () => {
  it(
    "renders every message list without throwing, warning or an unsafe URL",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          arbitraryMessageList(),
          fc.constantFrom("me", "bob"),
          async (messages, currentUserId) => {
            const { warnings, sources, opened } = await renderList(
              messages,
              currentUserId,
            );
            expect(warnings).toEqual([]);
            for (const url of sources)
              if (!bundledIcons.has(url))
                expect(isHttpUrl(url), String(url)).toBe(true);
            for (const url of opened) expect(isHttpUrl(url), url).toBe(true);
          },
        ),
        fuzzParameters(100),
      );
    },
    fuzzTimeout(),
  );
});

// Shrunk counterexamples of the property above (and of the web one, whose
// fixes the two SDKs share), kept as named cases.
describe("React Native rendering regressions", () => {
  const base: Message = {
    id: 1,
    channelId: "ch1",
    senderId: "me",
    type: "text",
    content: "",
    metadata: {},
    clientMsgId: "client-0",
    isDeleted: false,
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
    sendingStatus: "pending",
  };
  const expectClean = async (message: Message) => {
    const { warnings } = await renderList([message], "me");
    expect(warnings).toEqual([]);
  };

  it("renders a message type this client does not know", async () => {
    await expectClean({ ...base, type: "voice" as Message["type"] });
  });

  it("renders a file whose attachments lack every field", async () => {
    const attachment = {} as NonNullable<Message["attachments"]>[number];
    await expectClean({
      ...base,
      type: "file",
      attachments: [attachment, attachment],
    });
  });

  it("renders an Agent's activity items that repeat an id", async () => {
    const item = { id: "a", label: "", status: "pending" };
    await expectClean({
      ...base,
      senderId: "agent",
      metadata: { activity: [item, item] },
    });
  });

  it("renders an action card whose actions repeat an id", async () => {
    const option = { id: "approve", label: "" };
    await expectClean({
      ...base,
      type: "custom",
      customType: "action",
      metadata: { actions: [option, option] },
    });
  });
});
