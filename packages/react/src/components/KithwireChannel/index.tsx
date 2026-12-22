import { type ReactNode, useCallback, useMemo } from "react";
import {
  type Channel,
  type Message,
  type SendMessageParams,
  isVisibleTo,
  readByOthersUpTo,
} from "@kithwire/chat-core";
import { useChannel } from "../../hooks/useChannel";
import { useChannelScope } from "../../hooks/use-channel-scope";
import { useChannelSender } from "../../hooks/useChannelSender";
import { useMessages } from "../../hooks/useMessages";
import { useReadOnView } from "../../hooks/use-read-on-view";
import { useReadReceipts } from "../../hooks/useReadReceipts";
import { useTypingIndicator } from "../../hooks/useTypingIndicator";
import { useUpload } from "../../hooks/useUpload";
import { useLocalization } from "../../localization/provider";
import { useKithwireChatContext } from "../../providers/KithwireChatProvider";
import { ChatHeader } from "../ChatHeader/index";
import { ChatUIView } from "../ChatUI/ChatUIView";
import { MessageTimeline } from "../ChatUI/MessageTimeline";
import { ConnectionStatus } from "../ConnectionStatus/index";
import { MessageInput } from "../MessageInput/index";
import { PlaceholderEmpty, PlaceholderLoading } from "../PlaceHolder";
import { TypingIndicatorBubble } from "../TypingIndicatorBubble";
import { CardRegistry } from "../cards/CardRegistry";
import {
  CardRegistryContext,
  useCardRegistry,
} from "../cards/card-registry-context";
import type { CardRenderer } from "../cards/types";

/** What a custom composer gets: everything the built-in one is wired to. */
export interface KithwireChannelComposerProps {
  /** Sends a message; it shows at once and is kept until the gateway answers. */
  send: (params: SendMessageParams) => void;
  /**
   * Uploads a file and posts it; `null` when it failed or was abandoned.
   * Absent when `attachments` is `false`. A file is posted as chosen:
   * `onBeforeSendMessage`, `onMessageSent` and `onSendFailed` are for text
   * sends; an upload's failure shows in the channel and resolves `null`.
   */
  sendFile?: (file: File, content?: string) => Promise<Message | null>;
  uploading: boolean;
  /** Throttled; call on every edit that leaves text in the draft. */
  startTyping: () => void;
  stopTyping: () => void;
  /** The session has ended: nothing can be sent until the user signs in again. */
  disabled: boolean;
}

export interface KithwireChannelProps {
  channelId: string;
  /** Replaces the header; `null` shows none. */
  renderHeader?: (props: { channel: Channel }) => ReactNode;
  /** Replaces the composer. */
  renderComposer?: (props: KithwireChannelComposerProps) => ReactNode;
  /** Shows the conversation without a composer. */
  readOnly?: boolean;
  /** Card renderers for this channel, over the provider's `cardRenderers`. */
  cardRenderers?: Record<string, CardRenderer>;
  /** Shows the header's back button. */
  onBack?: () => void;
  /**
   * Changes a text message before it is sent, e.g. to add `metadata`. A
   * change that answers after the user, the client or the channel changed,
   * or after the channel unmounted, is dropped: nothing is sent.
   */
  onBeforeSendMessage?: (
    params: SendMessageParams,
  ) => SendMessageParams | Promise<SendMessageParams>;
  /** The gateway stored a text message, sent first or on retry. */
  onMessageSent?: (message: Message) => void;
  /** A text send, or its retry, was refused or gave up; the row offers a retry. */
  onSendFailed?: (error: Error) => void;
  /** The attach button and file uploads. Default `true`. */
  attachments?: boolean;
  /**
   * Marks the newest message as read while the page is visible. Default
   * `true`; pass `false` to keep read receipts in your own hands.
   */
  markAsRead?: boolean;
  className?: string;
}

/**
 * One channel, connected: its header, history, live messages and Streams,
 * who is typing, read receipts, uploads and the connection banner, from the
 * nearest `KithwireChatProvider`. Give it a height: it fills its container.
 */
export function KithwireChannel(props: KithwireChannelProps) {
  const { channelId, cardRenderers } = props;
  const { connectionState } = useKithwireChatContext();
  const scope = useChannelScope(channelId);
  const { channel, error, reload } = useChannel(channelId);
  const inherited = useCardRegistry();
  const registry = useMemo(
    () =>
      cardRenderers
        ? CardRegistry.fromMap(cardRenderers, inherited)
        : inherited,
    [cardRenderers, inherited],
  );
  if (!channel)
    return (
      <ChatUIView
        className={props.className}
        header={<ConnectionStatus state={connectionState} />}
        messageList={
          error ? (
            <ChannelUnavailable onRetry={reload} />
          ) : (
            <PlaceholderLoading />
          )
        }
        input={null}
      />
    );
  return (
    <CardRegistryContext.Provider value={registry}>
      {/* Another user, client or channel starts afresh: draft, uploads, sends. */}
      <ConnectedChannel key={scope} {...props} channel={channel} />
    </CardRegistryContext.Provider>
  );
}

function ChannelUnavailable({ onRetry }: { onRetry: () => void }) {
  const strings = useLocalization();
  return (
    <div
      data-testid="channel-unavailable"
      role="alert"
      className="kithwire-place-holder-1"
    >
      <span>{strings.CHANNEL_UNAVAILABLE}</span>
      <button
        type="button"
        className="kithwire-chat-ui-retry"
        onClick={onRetry}
      >
        {strings.RETRY}
      </button>
    </div>
  );
}

function MessagesUnavailable({ onRetry }: { onRetry: () => void }) {
  const strings = useLocalization();
  return (
    <div
      data-testid="messages-unavailable"
      role="alert"
      className="kithwire-place-holder-1"
    >
      <span>{strings.MESSAGES_UNAVAILABLE}</span>
      <button
        type="button"
        className="kithwire-chat-ui-retry"
        onClick={onRetry}
      >
        {strings.RETRY}
      </button>
    </div>
  );
}

function ConnectedChannel(props: KithwireChannelProps & { channel: Channel }) {
  const { channel, channelId, attachments = true } = props;
  const { connectionState, currentUserId } = useKithwireChatContext();
  const view = useMessages(channelId);
  const { receipts } = useReadReceipts(channelId);
  const typing = useTypingIndicator(channelId);
  const upload = useUpload(channelId);
  const onViewable = useReadOnView(channelId, props.markAsRead ?? true);
  const sender = useChannelSender(view, props);

  const composer: KithwireChannelComposerProps = {
    send: sender.send,
    sendFile: attachments ? upload.uploadAndSend : undefined,
    uploading: upload.uploading,
    startTyping: typing.startTyping,
    stopTyping: typing.stopTyping,
    disabled: connectionState === "unauthorized",
  };
  const header = props.renderHeader ? (
    props.renderHeader({ channel })
  ) : (
    <ChatHeader channel={channel} onBackClick={props.onBack} />
  );
  return (
    <ChatUIView
      className={props.className}
      header={
        <>
          <ConnectionStatus state={connectionState} />
          {header}
        </>
      }
      messageList={
        <MessageArea
          channel={channel}
          view={view}
          currentUserId={currentUserId}
          readUpTo={readByOthersUpTo(receipts, currentUserId)}
          onResend={sender.resend}
          onViewable={onViewable}
        />
      }
      input={
        <>
          <TypingIndicatorBubble
            userIds={typing.typingUserIds.filter((id) => id !== currentUserId)}
          />
          {upload.error && (
            <div
              data-testid="upload-error"
              role="alert"
              className="kithwire-channel-notice"
            >
              {upload.error}
            </div>
          )}
          {!props.readOnly &&
            (props.renderComposer ? (
              props.renderComposer(composer)
            ) : (
              <DefaultComposer composer={composer} />
            ))}
        </>
      }
    />
  );
}

function MessageArea({
  channel,
  view,
  currentUserId,
  readUpTo,
  onResend,
  onViewable,
}: {
  channel: Channel;
  view: ReturnType<typeof useMessages>;
  currentUserId: string;
  readUpTo: number;
  onResend: (clientMsgId: string) => void;
  onViewable: ((messages: readonly Message[]) => void) | undefined;
}) {
  const empty = !view.messages.some((m) => isVisibleTo(m, currentUserId));
  if (empty && view.status === "loading") return <PlaceholderLoading />;
  if (empty && view.status === "error")
    return <MessagesUnavailable onRetry={view.reload} />;
  // A page may hold only messages this user may not see: older ones remain.
  if (empty && view.hasMore)
    return <LoadEarlier loading={view.loadingMore} onLoad={view.loadMore} />;
  if (empty) return <PlaceholderEmpty />;
  return (
    <MessageTimeline
      channel={channel}
      messages={view.messages}
      currentUserId={currentUserId}
      enableMessageGrouping
      onLoadMore={view.loadMore}
      readUpTo={readUpTo}
      onResend={onResend}
      onViewableMessagesChange={onViewable}
    />
  );
}

function LoadEarlier({
  loading,
  onLoad,
}: {
  loading: boolean;
  onLoad: () => void;
}) {
  const strings = useLocalization();
  return (
    <div data-testid="load-earlier" className="kithwire-place-holder-1">
      <button
        type="button"
        className="kithwire-chat-ui-retry"
        disabled={loading}
        onClick={onLoad}
      >
        {strings.LOAD_MORE}
      </button>
    </div>
  );
}

function DefaultComposer({
  composer,
}: {
  composer: KithwireChannelComposerProps;
}) {
  const { startTyping, stopTyping, sendFile } = composer;
  const onTypingChange = useCallback(
    (isTyping: boolean) => (isTyping ? startTyping() : stopTyping()),
    [startTyping, stopTyping],
  );
  const onAttach = useCallback(
    (file: File) => void sendFile?.(file),
    [sendFile],
  );
  return (
    <MessageInput
      onSend={composer.send}
      onTypingChange={onTypingChange}
      onAttach={sendFile ? onAttach : undefined}
      uploading={composer.uploading}
      disabled={composer.disabled}
    />
  );
}
