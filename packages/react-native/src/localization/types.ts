import type { Channel } from "@kithwire/chat-core";

export interface ChatStringSet {
  HEADER_TITLE: (channel: Channel) => string;
  MESSAGE_INPUT_PLACEHOLDER: string;
  /** Accessible name for the composer input (distinct from placeholder to avoid iOS duplication). */
  MESSAGE_INPUT_LABEL: string;
  SEND_BUTTON: string;
  /**
   * `count` users are typing; `names` holds the ones a name is known for,
   * and may be shorter. Never show a user id in its place.
   */
  TYPING_INDICATOR: (names: readonly string[], count: number) => string;
  /** Stands in for a user whose name is not known. */
  UNKNOWN_USER: string;
  CONNECTION_CONNECTING: string;
  CONNECTION_RECONNECTING: string;
  CONNECTION_DISCONNECTED: string;
  CONNECTION_RECONNECTED: string;
  CONNECTION_UNAUTHORIZED: string;
  NO_MESSAGES: string;
  LOADING: string;
  DATE_TODAY: string;
  DATE_YESTERDAY: string;
  NEW_MESSAGES: (count: number) => string;
  REPLY_TO: string;
  EDITED: string;
  EDIT_MESSAGE: string;
  DELETE_MESSAGE: string;
  COPY_MESSAGE: string;
  AGENT_BADGE: string;
  REASONING_LABEL: string;
  ACTIVITY_COMPLETE: (count: number) => string;
  ACTIVITY_STATUS_PENDING: string;
  ACTIVITY_STATUS_RUNNING: string;
  ACTIVITY_STATUS_DONE: string;
  ACTIVITY_STATUS_ERROR: string;
  STREAMING: string;
  LOADING_PREVIEW: string;
  PREVIEW_UNAVAILABLE: string;
  RETRY_PREVIEW: string;
  OPEN_FILE: string;
  PLAY_VIDEO: string;
  FILE_DETAILS: string;
  FILE_UNAVAILABLE: string;
  ATTACHMENT: string;
  CLOSE_PREVIEW: string;
  ATTACH_FILE: string;
  ATTACH_PHOTO: string;
  ATTACH_DOCUMENT: string;
  ATTACH_CHOOSE: string;
  CANCEL_REPLY: string;
  SEND_MESSAGE: string;
  MESSAGE_SENT: string;
  MESSAGE_FAILED: string;
  MESSAGE_DELETED: string;
  OPENING: string;
  FILE_RETRY_ERROR: string;
  OPEN_FILE_ERROR: string;
  OPEN_FILE_RETRY_ERROR: string;
  RETRY_PROVIDER_REQUIRED: string;
  FILE_PREVIEW: string;
  DIALOG: string;
  CLOSE: string;
  PREVIEW: string;
  DOCUMENT_HINT: string;
  DOWNLOAD: string;
  SENDING: string;
  SENT: string;
  /** An own message another participant has read. */
  READ: string;
  FAILED: string;
  RETRY: string;
  /** The channel could not be loaded, or the user may not see it. */
  CHANNEL_UNAVAILABLE: string;
  MESSAGES_UNAVAILABLE: string;
  UPLOADING: string;
  YOU: string;
  /** Another participant whose name reads as `YOU`. */
  NAMED_LIKE_YOU: (name: string) => string;
  ACTION_RETRY: string;
  ANSWERED: string;
  EDITING: (content: string) => string;
  REPLYING_TO: (content: string) => string;
  CANCEL: string;
  BACK: string;
  FILE_TYPE_GENERIC: string;
  MESSAGE_ACTIONS: string;
  UPLOAD_TOO_LARGE: string;
  UPLOAD_FAILED: string;
  UPLOAD_SIZE_MISMATCH: string;
  /** Shown for a message the SDK cannot render. */
  UNKNOWN_MESSAGE: string;
  /** A Card Action on a card that has no server id yet. */
  CARD_ACTION_NOT_SENT: string;
  /** A Card Action the gateway refused or never acknowledged. */
  CARD_ACTION_FAILED: string;
  LOAD_MORE: string;
  ONLINE_COUNT: (count: number) => string;
  PARTICIPANT_COUNT: (count: number) => string;
  /** Shown when the signed-in user belongs to no channels. */
  NO_CHANNELS: string;
  /** Shown when the channel list fails to load. */
  CHANNELS_UNAVAILABLE: string;
  /** Accessible unread badge summary for a channel row. */
  UNREAD_MESSAGES: (count: number, capped: boolean) => string;
}
