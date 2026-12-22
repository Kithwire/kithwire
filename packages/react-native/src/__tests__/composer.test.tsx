import React, { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { Message, SendMessageParams } from "@kithwire/chat-core";
import { DefaultChatInput } from "../modules/Input";
import { byLabel, byTestId } from "./helpers/queries";

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const original: Message = {
  id: 7,
  channelId: "ch1",
  senderId: "u1",
  type: "text",
  content: "Draft",
  metadata: {},
  clientMsgId: "c7",
  isDeleted: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  sendingStatus: "sent",
};

function typeAndSend(tree: ReactTestRenderer, text: string) {
  act(() => byTestId(tree.root, "message-input").props["onChangeText"](text));
  act(() => byLabel(tree.root, "Send message").props["onPress"]());
}

describe("DefaultChatInput", () => {
  it("fits a wrapped iOS prompt after a multiline send without replacing the input", () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(<DefaultChatInput onSend={() => {}} />);
    });
    const field = byTestId(tree.root, "message-input");
    const probe = byTestId(tree.root, "input-prompt-measure");
    expect(probe.props["accessible"]).toBe(false);
    act(() =>
      probe.props["onLayout"]({ nativeEvent: { layout: { height: 78 } } }),
    );
    const style = () => Object.assign({}, ...field.props["style"]);
    expect(style().height).toBeGreaterThanOrEqual(
      78 + 2 * style().paddingVertical,
    );
    typeAndSend(tree, "One\nTwo\nThree");
    expect(byTestId(tree.root, "message-input")).toBe(field);
    expect(style().height).toBeGreaterThanOrEqual(
      78 + 2 * style().paddingVertical,
    );
    act(() =>
      probe.props["onLayout"]({ nativeEvent: { layout: { height: 20 } } }),
    );
    expect(style().height).toBe(48);
  });

  it("submits an edit instead of sending a new message", () => {
    const sent: SendMessageParams[] = [];
    const edits: string[] = [];
    let editing = true;
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <DefaultChatInput
          onSend={(params) => sent.push(params)}
          edit={{
            message: original,
            onSubmit: (content) => edits.push(content),
            onCancel: () => {
              editing = false;
            },
          }}
        />,
      );
    });
    typeAndSend(tree, "  Final text ");
    expect(edits).toEqual(["Final text"]);
    expect(sent).toEqual([]);
    expect(editing).toBe(false);
  });

  it("sends a reply with the replied-to message as parent", () => {
    const sent: SendMessageParams[] = [];
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        <DefaultChatInput
          onSend={(params) => sent.push(params)}
          replyTo={original}
        />,
      );
    });
    typeAndSend(tree, "Agreed");
    expect(sent).toEqual([
      expect.objectContaining({ content: "Agreed", parentId: 7 }),
    ]);
  });
});
