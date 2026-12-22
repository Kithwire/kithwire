import type { ReactNode } from "react";
import type { Channel, Message, SendMessageParams } from "@kithwire/chat-core";
import type { MessageRenderProps } from "../modules/types";

/** What a connected conversation takes besides the channel itself. */
export interface ChatBehaviorProps {
  /**
   * Changes a text message before it is sent, e.g. to add `metadata`. A
   * change that answers after the user, the client or the channel changed,
   * or after the conversation unmounted, is dropped: nothing is sent. Files
   * are posted as picked.
   */
  onBeforeSendMessage?: (
    params: SendMessageParams,
  ) => SendMessageParams | Promise<SendMessageParams>;
  /** The gateway stored a text message, sent first or on retry. */
  onMessageSent?: (message: Message) => void;
  /** A text send, or its retry, was refused or gave up; the row offers a retry. */
  onSendFailed?: (error: Error) => void;
  renderMessage?: (props: MessageRenderProps) => ReactNode;
  enableMessageGrouping?: boolean;
  /** Shows the conversation without a composer. */
  readOnly?: boolean;
  /**
   * The attach button and file uploads. Default `true`; shown only when the
   * provider has `platformServices` with a file service to pick with.
   */
  attachments?: boolean;
  /**
   * Marks the newest message on screen as read while the app is active and
   * the screen has focus. Default `true`; pass `false` to keep read receipts
   * in your own hands.
   */
  markAsRead?: boolean;
  /**
   * Whether this screen is the one the user sees. Default `true`; pass
   * `false` while another screen covers it (React Navigation:
   * `focused={useIsFocused()}`), so nothing is marked read behind it.
   */
  focused?: boolean;
  /**
   * Wrap the conversation in a `KeyboardAvoidingView`. Default `true`; pass
   * `false` when the host screen already owns keyboard avoidance so iOS never
   * nests two `KeyboardAvoidingView`s.
   */
  avoidKeyboard?: boolean;
  /**
   * Wrap the conversation in a `SafeAreaView`. Default `true`; pass `false`
   * when the host screen already applies safe-area insets.
   */
  useSafeArea?: boolean;
}

export interface ChatFragmentProps extends ChatBehaviorProps {
  channel: Channel;
  onPressHeaderLeft?: () => void;
  onPressHeaderRight?: () => void;
}
