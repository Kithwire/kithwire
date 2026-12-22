import type { Channel } from "@kithwire/chat-core";

export interface ChatStringSet {
  HEADER_TITLE: (channel: Channel) => string;
  MESSAGE_INPUT_PLACEHOLDER: string;
  SEND_BUTTON: string;
  /**
   * Who is typing. `names` holds the display names that are known and
   * `count` how many people are typing, so `names` may be shorter (or
   * empty): word the rest without an id, e.g. "Someone is typing…".
   */
  TYPING_INDICATOR: (names: readonly string[], count: number) => string;
  /** Stands in for a person whose display name is not known; never their id. */
  UNKNOWN_USER: string;
  CONNECTION_CONNECTING: string;
  CONNECTION_RECONNECTING: string;
  CONNECTION_DISCONNECTED: string;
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
  /** The reasoning disclosure's label while the Agent is still reasoning. */
  REASONING_IN_PROGRESS: string;
  /** Summary of a fully completed activity list, e.g. "3 steps completed". */
  ACTIVITY_COMPLETE: (count: number) => string;
  /** Accessible names for activity status glyphs. */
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
  FILE_UNAVAILABLE: string;
  ATTACHMENT: string;
  /** Accessible name of an attachment's button: what it does, to which file. */
  ATTACHMENT_ACTION: (action: string, fileName: string) => string;
  /** A file row's details: its type label and its size in bytes. */
  FILE_DETAILS: (type: string, bytes: number) => string;
  /** Type label for a file without an extension. */
  FILE_TYPE_GENERIC: string;
  CLOSE_PREVIEW: string;
  ATTACH_FILE: string;
  CANCEL_REPLY: string;
  SEND_MESSAGE: string;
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
  /** The viewer's link that opens or downloads the file. */
  DOWNLOAD: (fileName: string) => string;
  SENDING: string;
  SENT: string;
  /** An own message another participant has read. */
  READ: string;
  /** Under an own message: its time and its delivery status. */
  MESSAGE_STATUS: (time: string, status: string) => string;
  FAILED: string;
  /** Sends a failed message again, and reloads messages that did not load. */
  RETRY: string;
  /** Loads older history while the messages shown so far are none. */
  LOAD_MORE: string;
  /** The channel could not be loaded (not a member, not found, offline). */
  CHANNEL_UNAVAILABLE: string;
  /** The first page of messages could not be loaded. */
  MESSAGES_UNAVAILABLE: string;
  /** The attach button while a file uploads. */
  UPLOADING: string;
  YOU: string;
  /** Another participant whose name reads as `YOU`. */
  NAMED_LIKE_YOU: (name: string) => string;
  ACTION_RETRY: string;
  /** Who answered an action card, and the option they chose. */
  ANSWERED: (who: string, choice: string) => string;
  EDITING: (content: string) => string;
  REPLYING_TO: (content: string) => string;
  CANCEL: string;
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
  CONNECTION_UNAUTHORIZED: string;
  BACK: string;
  CHANNEL_ACTIONS: string;
  PARTICIPANT_COUNT: (count: number) => string;
  SCROLL_TO_LATEST: string;
  MESSAGE_LIST: string;
  /** Default accessible label for the channel list listbox. */
  CHANNEL_LIST: string;
  /** Shown when the user has no conversations yet. */
  NO_CHANNELS: string;
  /** Shown when the channel list failed to load. */
  CHANNELS_UNAVAILABLE: string;
  /** Last-message preview label for an image attachment without caption. */
  PHOTO: string;
  /** Last-message preview label for a video attachment without caption. */
  VIDEO: string;
  /** Accessible label for a channel's unread pill badge. */
  UNREAD_COUNT_LABEL: (count: number, capped: boolean) => string;
}
