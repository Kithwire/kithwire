import type { Message } from "@kithwire/chat-core";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import { arbitraryMessageList } from "@kithwire/chat-core/testing/arbitraries";
import fc from "fast-check";
import { afterEach, beforeAll, describe, it, vi } from "vitest";
import { MessageTimeline } from "../components/ChatUI/MessageTimeline";
import { MessageContent } from "../components/MessageContent";
import { CardRegistryContext } from "../providers/KithwireChatProvider";
import { channel, expectSafe, registry, render } from "./helpers/render-check";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(() => vi.restoreAllMocks());

describe("web rendering of arbitrary messages", () => {
  it(
    "renders every timeline without throwing, warning or an unsafe URL",
    () => {
      fc.assert(
        fc.property(
          arbitraryMessageList(),
          fc.constantFrom("me", "bob"),
          fc.boolean(),
          (messages: Message[], currentUserId, grouping) => {
            expectSafe(
              render(
                <CardRegistryContext.Provider value={registry}>
                  <MessageTimeline
                    channel={channel}
                    messages={messages}
                    currentUserId={currentUserId}
                    enableMessageGrouping={grouping}
                    onLoadMore={() => {}}
                  />
                </CardRegistryContext.Provider>,
              ),
            );
          },
        ),
        fuzzParameters(150),
      );
    },
    fuzzTimeout(),
  );

  it(
    "renders every message body on its own, with or without the built-in cards",
    () => {
      fc.assert(
        fc.property(
          arbitraryMessageList("ch1", 1),
          fc.boolean(),
          fc.boolean(),
          fc.boolean(),
          (messages: Message[], isOwn, senderIsAgent, withCards) => {
            const [message] = messages;
            if (!message) return;
            const body = (
              <MessageContent
                message={message}
                isOwn={isOwn}
                senderIsAgent={senderIsAgent}
              />
            );
            expectSafe(
              render(
                withCards ? (
                  <CardRegistryContext.Provider value={registry}>
                    {body}
                  </CardRegistryContext.Provider>
                ) : (
                  body
                ),
              ),
            );
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});
