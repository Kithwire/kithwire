import type { ComponentType, ReactNode } from "react";
import type { Channel, Message, SendMessageParams } from "@kithwire/chat-core";

export interface ChatHeaderProps {
  channel: Channel;
  /** Live reports for this identity, keyed by user ID. */
  presence?: ReadonlyMap<string, "online" | "offline">;
  onPressLeft?: () => void;
  onPressRight?: () => void;
}

export interface ChatMessageListProps {
  messages: Message[];
  loading: boolean;
  onLoadMore: () => void;
  renderMessage?: (props: MessageRenderProps) => ReactNode;
  enableMessageGrouping?: boolean;
  currentUserId: string;
  /** Senders that are Agent participants; their messages get agent extras. */
  agentIds?: ReadonlySet<string>;
  /** Why the messages could not be loaded; shown while there are none. */
  error?: Error | null;
  /** Loads the messages again after `error`. */
  onRetry?: () => void;
  /** Own messages up to this id show as read (`readByOthersUpTo`). */
  readUpTo?: number;
  /** Sends the failed own message with this `clientMsgId` again. */
  onResend?: (clientMsgId: string) => void;
  /**
   * Older history remains: keep offering `onLoadMore`, also while none of
   * the messages loaded so far is shown to this user.
   */
  hasMore?: boolean;
  /**
   * Call with the messages whose rows are on screen, after every change
   * (FlatList `onViewableItemsChanged`). Read receipts are given only for
   * these: a custom list that never calls it marks nothing read.
   */
  onViewableMessagesChange?: (messages: readonly Message[]) => void;
}

export interface MessageRenderProps {
  message: Message;
  isOwn: boolean;
  groupWithPrev: boolean;
  groupWithNext: boolean;
  senderIsAgent: boolean;
  /** An own message another participant has read. */
  isRead: boolean;
}

/** A message being edited in the composer; the composer submits the new content. */
export interface ComposerEdit {
  message: Message;
  onSubmit: (content: string) => void;
  onCancel: () => void;
}

export interface ChatInputProps {
  onSend: (params: SendMessageParams) => void;
  /** Sends the next message as a reply (`parentId`) to this one. */
  replyTo?: Message;
  onCancelReply?: () => void;
  /** Edits this message instead of sending a new one. */
  edit?: ComposerEdit;
  /**
   * Told `true` on every edit that leaves text in the draft, and `false`
   * once when that draft is sent or emptied: wire it to
   * `useTypingIndicator`'s `startTyping` / `stopTyping`, which throttle.
   */
  onTypingChange?: (typing: boolean) => void;
  /** Shows the attach button; called when the user presses it. */
  onAttach?: () => void;
  /** A file is uploading: the attach button waits for it. */
  uploading?: boolean;
  /** Nothing can be written or sent. */
  disabled?: boolean;
}

export interface ChatModule {
  Header: ComponentType<ChatHeaderProps>;
  MessageList: ComponentType<ChatMessageListProps>;
  Input: ComponentType<ChatInputProps>;
}
