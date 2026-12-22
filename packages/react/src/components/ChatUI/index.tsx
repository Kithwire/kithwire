import type { ReactNode } from "react";
import type {
  Channel,
  ConnectionState,
  Message,
  SendMessageParams,
} from "@kithwire/chat-core";
import { isVisibleTo } from "@kithwire/chat-core";
import { ChatHeader } from "../ChatHeader/index";
import { ConnectionStatus } from "../ConnectionStatus/index";
import { MessageInput } from "../MessageInput/index";
import { PlaceholderEmpty, PlaceholderLoading } from "../PlaceHolder";
import { TypingIndicatorBubble } from "../TypingIndicatorBubble";
import { ChatUIView } from "./ChatUIView";
import { MessageTimeline, type MessageTimelineProps } from "./MessageTimeline";

export interface ChatUIProps {
  channel: Channel;
  messages: Message[];
  loading: boolean;
  currentUserId: string;
  connectionState: ConnectionState;
  typingUserIds?: string[];
  /** Own messages up to this id show as read (`readByOthersUpTo`). */
  readUpTo?: number;
  onSend: (params: SendMessageParams) => void;
  onLoadMore: () => void;
  /** Offers to send a failed own message again (`useMessages().resend`). */
  onResend?: (clientMsgId: string) => void;
  onBackClick?: () => void;
  onHeaderActionClick?: () => void;

  // Render prop overrides
  renderChannelHeader?: (props: { channel: Channel }) => ReactNode;
  renderMessageInput?: () => ReactNode;
  /** `senderIsAgent` comes from the channel participant's `isAgent`. */
  renderMessage?: MessageTimelineProps["renderMessage"];
  renderMessageContent?: MessageTimelineProps["renderMessageContent"];
  renderCustomSeparator?: (props: { date: string }) => ReactNode;
  renderPlaceholderLoader?: () => ReactNode;
  renderPlaceholderEmpty?: () => ReactNode;
  renderTypingIndicator?: (props: { userIds: string[] }) => ReactNode;

  enableTypingIndicator?: boolean;
  enableMessageGrouping?: boolean;
  className?: string;
}

function MessageListArea(props: ChatUIProps) {
  const { loading, messages, currentUserId } = props;
  if (loading)
    return props.renderPlaceholderLoader ? (
      props.renderPlaceholderLoader()
    ) : (
      <PlaceholderLoading />
    );
  if (!messages.some((m) => isVisibleTo(m, currentUserId)))
    return props.renderPlaceholderEmpty ? (
      props.renderPlaceholderEmpty()
    ) : (
      <PlaceholderEmpty />
    );
  return (
    <MessageTimeline
      channel={props.channel}
      messages={messages}
      currentUserId={currentUserId}
      enableMessageGrouping={props.enableMessageGrouping ?? true}
      onLoadMore={props.onLoadMore}
      readUpTo={props.readUpTo}
      onResend={props.onResend}
      renderMessage={props.renderMessage}
      renderMessageContent={props.renderMessageContent}
      renderCustomSeparator={props.renderCustomSeparator}
    />
  );
}

export function ChatUI(props: ChatUIProps) {
  const {
    channel,
    connectionState,
    typingUserIds = [],
    enableTypingIndicator = true,
  } = props;
  const header = (
    <>
      {props.renderChannelHeader ? (
        props.renderChannelHeader({ channel })
      ) : (
        <ChatHeader
          channel={channel}
          onBackClick={props.onBackClick}
          onHeaderActionClick={props.onHeaderActionClick}
        />
      )}
      <ConnectionStatus state={connectionState} />
    </>
  );
  const typing =
    enableTypingIndicator &&
    (props.renderTypingIndicator ? (
      props.renderTypingIndicator({ userIds: typingUserIds })
    ) : (
      <TypingIndicatorBubble userIds={typingUserIds} />
    ));
  const input = (
    <>
      {typing}
      {props.renderMessageInput ? (
        props.renderMessageInput()
      ) : (
        <MessageInput onSend={props.onSend} />
      )}
    </>
  );
  return (
    <ChatUIView
      header={header}
      messageList={<MessageListArea {...props} />}
      input={input}
      className={props.className}
    />
  );
}
