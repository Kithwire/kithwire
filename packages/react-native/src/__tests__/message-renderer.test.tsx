import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { Message } from "@kithwire/chat-core";
import { MessageRenderer } from "../components/messages/MessageRenderer";
import { visibleTexts } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const pending: Message = {
  id: 0,
  channelId: "ch1",
  senderId: "u1",
  type: "text",
  content: "On its way",
  metadata: {},
  clientMsgId: "c1",
  isDeleted: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.001Z",
  sendingStatus: "pending",
};

describe("MessageRenderer", () => {
  it("does not mark an unconfirmed message as edited", () => {
    for (const groupWithNext of [false, true]) {
      let tree!: ReactTestRenderer;
      act(() => {
        tree = create(
          <MessageRenderer
            message={pending}
            isOwn
            groupWithPrev={false}
            groupWithNext={groupWithNext}
          />,
        );
      });
      expect(visibleTexts(tree.root).join(" ")).not.toContain("Edited");
    }
  });
});
