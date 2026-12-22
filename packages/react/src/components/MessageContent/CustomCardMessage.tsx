import React, { createElement } from "react";
import {
  buildCardRenderProps,
  isVisibleTo,
  type Message,
} from "@kithwire/chat-core";
import { useOptionalKithwireChatContext } from "../../providers/KithwireChatProvider";
import { useCardRegistry } from "../cards/card-registry-context";
import type { LegacyCardActionHandler } from "../cards/types";

interface Props {
  message: Message;
  /**
   * The sender's `Participant.isAgent`, passed on to the renderer as
   * `senderIsAgent`. Never read from the message: any member can write
   * `metadata.agent`.
   */
  senderIsAgent?: boolean;
  /** Optional application callback, invoked alongside the gateway send. */
  onAction?: LegacyCardActionHandler;
}

export function CustomCardMessage({
  message,
  senderIsAgent = false,
  onAction,
}: Props) {
  const registry = useCardRegistry();
  const ctx = useOptionalKithwireChatContext();
  const currentUserId = ctx?.currentUserId;
  // Belt-and-braces: MessageContent already skips hidden messages, but this
  // component is exported for products that compose bubbles themselves.
  if (!isVisibleTo(message, currentUserId)) return null;
  const customType = message.customType;
  const renderer =
    customType === undefined ? undefined : registry?.cardFor(customType);

  if (customType !== undefined && renderer) {
    // Rendered as an element (not called inline) so a renderer may hold its
    // own state, e.g. an in-flight or failed onAction.
    return createElement(
      renderer,
      buildCardRenderProps({
        message,
        customType,
        client: ctx?.client,
        currentUserId,
        senderIsAgent,
        onAction,
      }),
    );
  }

  return (
    <div
      data-testid="custom-card-message"
      className="kithwire-custom-card-fallback"
    >
      {message.content}
    </div>
  );
}
