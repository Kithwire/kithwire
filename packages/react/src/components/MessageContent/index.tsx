import type { ComponentType } from "react";
import {
  getMessageType,
  isStreamPlaceholder,
  isVisibleTo,
  type Message,
  type ResolvedMessageType,
} from "@kithwire/chat-core";
import { useLocalization } from "../../localization/provider";
import { useOptionalKithwireChatContext } from "../../providers/KithwireChatProvider";
import { getAgentExtras } from "../cards/agent-renderers";
import { AgentExtras } from "./AgentExtras";
import { CustomCardMessage } from "./CustomCardMessage";
import { FileMessage } from "./FileMessage";
import { ImageMessage } from "./ImageMessage";
import { SystemMessage } from "./SystemMessage";
import { TextMessage } from "./TextMessage";
import { UnknownMessage } from "./UnknownMessage";

interface Props {
  message: Message;
  isOwn: boolean;
  /** Whether the sender is an Agent participant; only then are reasoning and activity shown. */
  senderIsAgent?: boolean;
  className?: string;
}

const BODY: Record<
  ResolvedMessageType,
  ComponentType<{ message: Message; isOwn: boolean; senderIsAgent: boolean }>
> = {
  text: TextMessage,
  file: FileMessage,
  "file.image": ImageMessage,
  "file.video": FileMessage,
  system: SystemMessage,
  custom: CustomCardMessage,
  unknown: UnknownMessage,
};

export function MessageContent({
  message,
  isOwn,
  senderIsAgent = false,
  className,
}: Props) {
  const strings = useLocalization();
  const ctx = useOptionalKithwireChatContext();
  // visible_to is a rendering hint: users outside the list see nothing.
  if (!isVisibleTo(message, ctx?.currentUserId)) return null;
  if (message.isDeleted)
    return (
      <SystemMessage
        message={{ ...message, content: strings.MESSAGE_DELETED }}
      />
    );
  const type = getMessageType(message);
  const Body = BODY[type];
  const extras = getAgentExtras(message, senderIsAgent);
  const hasAgentExtras =
    extras !== null &&
    (Boolean(extras.reasoning) || (extras.activity?.length ?? 0) > 0);
  const hideEmptyStreamBubble =
    type === "text" &&
    message.content === "" &&
    isStreamPlaceholder(message) &&
    hasAgentExtras;
  return (
    <div data-testid="message-content" className={className}>
      <AgentExtras message={message} senderIsAgent={senderIsAgent} />
      {!hideEmptyStreamBubble && (
        <Body message={message} isOwn={isOwn} senderIsAgent={senderIsAgent} />
      )}
    </div>
  );
}
