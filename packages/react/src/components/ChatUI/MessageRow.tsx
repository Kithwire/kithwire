import { memo, type ReactNode } from "react";
import { carriedSenderName, isEdited, type Message } from "@kithwire/chat-core";
import { useUserNames } from "../../hooks/useUserNames";
import { useLocalization } from "../../localization/provider";
import { SENDING_STATUS_TEXT } from "../../localization/sending-status";
import { AgentBadge } from "../AgentBadge";
import { Avatar } from "../Avatar";
import { MessageContent } from "../MessageContent/index";
import { cssVariables } from "../css-variables";

const shortTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
});

function formatShortTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : shortTimeFormatter.format(date);
}

export interface MessageRowProps {
  message: Message;
  isOwn: boolean;
  senderIsAgent: boolean;
  groupWithPrev: boolean;
  groupWithNext: boolean;
  /** Resolved parent message when `message.parentId` is present in the timeline. */
  parentMessage?: Message;
  /** An own message another participant has read. */
  isRead?: boolean;
  /** Offers to send a failed own message again. */
  onResend?: (clientMsgId: string) => void;
  renderMessageContent?: (props: {
    message: Message;
    isOwn: boolean;
    senderIsAgent: boolean;
  }) => ReactNode;
}

/** The default row: sender name, content, avatar, edited mark, time and own status. */
export const MessageRow = memo(function MessageRow({
  message,
  isOwn,
  senderIsAgent,
  groupWithPrev,
  groupWithNext,
  parentMessage,
  isRead = false,
  onResend,
  renderMessageContent,
}: MessageRowProps) {
  const strings = useLocalization();
  const resolveUserName = useUserNames();
  const isSystemOrDeleted = message.type === "system" || message.isDeleted;

  if (isSystemOrDeleted) {
    return (
      <div
        data-testid="message-row"
        className="kithwire-chat-ui-1"
        data-group-start={!groupWithPrev}
        data-incoming={false}
        data-system="true"
        style={cssVariables({
          "--kithwire-chat-ui-1-align-items": "center",
        })}
      >
        <div className="kithwire-chat-ui-3 kithwire-system-row-content">
          {renderMessageContent ? (
            renderMessageContent({ message, isOwn, senderIsAgent })
          ) : (
            <MessageContent
              message={message}
              isOwn={isOwn}
              senderIsAgent={senderIsAgent}
            />
          )}
        </div>
      </div>
    );
  }

  // A name, or the localized stand-in: the sender's id is never shown.
  const name =
    resolveUserName(message.senderId, carriedSenderName(message)) ??
    strings.UNKNOWN_USER;
  const failed = isOwn && message.sendingStatus === "failed";
  const status = isRead
    ? strings.READ
    : strings[SENDING_STATUS_TEXT[message.sendingStatus]];
  const time = formatShortTime(message.createdAt);
  const showReplyQuote = message.parentId !== undefined;
  const parentName = parentMessage
    ? (resolveUserName(
        parentMessage.senderId,
        carriedSenderName(parentMessage),
      ) ?? strings.UNKNOWN_USER)
    : undefined;
  const parentSnippet = parentMessage
    ? parentMessage.isDeleted
      ? strings.MESSAGE_DELETED
      : parentMessage.content.trim() || strings.ATTACHMENT
    : undefined;

  const contentNode = (
    <div className="kithwire-chat-ui-3">
      {showReplyQuote && (
        <div className="kithwire-reply-quote" data-testid="reply-quote">
          <span className="kithwire-reply-quote-author">
            {parentName
              ? `${strings.REPLY_TO}: ${parentName}`
              : strings.REPLY_TO}
          </span>
          {parentSnippet && (
            <span className="kithwire-reply-quote-text">{parentSnippet}</span>
          )}
        </div>
      )}
      {renderMessageContent ? (
        renderMessageContent({ message, isOwn, senderIsAgent })
      ) : (
        <MessageContent
          message={message}
          isOwn={isOwn}
          senderIsAgent={senderIsAgent}
        />
      )}
    </div>
  );

  return (
    <div
      data-testid="message-row"
      className="kithwire-chat-ui-1"
      data-group-start={!groupWithPrev}
      data-incoming={!isOwn}
      style={cssVariables({
        "--kithwire-chat-ui-1-align-items": isOwn ? "flex-end" : "flex-start",
      })}
    >
      {!groupWithPrev && !isOwn && (
        <span className="kithwire-chat-ui-2">
          {name}
          {senderIsAgent && <AgentBadge />}
        </span>
      )}
      {!isOwn ? (
        <div className="kithwire-row-body">
          <div className="kithwire-avatar-slot">
            {!groupWithNext && (
              <Avatar
                className="kithwire-group-avatar"
                isAgent={senderIsAgent}
                showAgentBadge={false}
                name={name}
                url={message.sender?.profileUrl}
              />
            )}
          </div>
          {contentNode}
        </div>
      ) : (
        contentNode
      )}
      {isEdited(message) && groupWithNext && !failed && (
        <span className="kithwire-chat-ui-4 kithwire-row-meta">
          {strings.EDITED}
        </span>
      )}
      {(!groupWithNext || failed) && (
        <span
          className="kithwire-chat-ui-4 kithwire-row-meta"
          data-testid="message-status"
          data-failed={failed || undefined}
        >
          {isEdited(message) && <span>{strings.EDITED} · </span>}
          {isOwn ? strings.MESSAGE_STATUS(time, status) : time}
          {failed && onResend && (
            <button
              type="button"
              className="kithwire-chat-ui-retry"
              onClick={(event) => {
                if (event?.detail === 0) {
                  event.currentTarget
                    .closest<HTMLElement>('[role="log"]')
                    ?.focus({ preventScroll: true });
                }
                onResend(message.clientMsgId);
              }}
            >
              {strings.RETRY}
            </button>
          )}
        </span>
      )}
    </div>
  );
});
