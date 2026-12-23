import type { ClientAction } from "../protocol/client-actions";
import type { PresenceStatus } from "../protocol/frames";
import type { AuthError } from "./auth-error";
import type { IdentityReset } from "./chat-events";
import type { FrameDecodeError } from "../protocol/decode-server-frame";
import type { ProtocolError, StoredSendsDiscardedError } from "./errors";
import type { ChatClientOptions } from "./options";
import type { Unsubscribe } from "../types/common";
import type { ConnectionState } from "../transport/types";
import type {
  Channel,
  ChannelListPage,
  CreateChannelParams,
  ListChannelsParams,
  UnreadSummary,
  UnreadSummaryParams,
  UpdateChannelParams,
  AddParticipantParams,
  Participant,
} from "../types/channel";
import type {
  Message,
  MessageUpdate,
  MessagesRefresh,
  SendMessageParams,
  UpdateMessageParams,
  GetMessagesParams,
  PendingMessage,
  SendFileMessageParams,
  UploadUrlParams,
  UploadUrlResponse,
} from "../types/message";
import type {
  StreamEnd,
  StreamEndStatus,
  StreamIdentity,
  StreamKind,
  StreamUpdate,
} from "../types/stream";
import type { CardActionEvent } from "../types/card";
import type { PushDevice } from "../push/push-payload";

/** Subset of ChatClient the SDKs' useUpload hooks need. */
export interface UploadCapableClient {
  /** Presigns the upload of one file to the channel. */
  requestUpload(
    channelId: string,
    params: UploadUrlParams,
  ): Promise<UploadUrlResponse>;
  /** Posts a file message for files uploaded through `requestUpload`. */
  sendFileMessage(
    channelId: string,
    params: SendFileMessageParams,
  ): Promise<Message>;
}

export interface ChatClient extends UploadCapableClient {
  configure(options: ChatClientOptions): void;
  // Connection
  /**
   * Resolves once the gateway established this connection. Rejects with
   * RequestSupersededError when another `connect` or a `disconnect` was
   * called before that: the connection that follows is not this call's.
   */
  connect(userId: string): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * The user `connect` last named: whose messages `sendMessage` makes and
   * whose data requests load. Undefined before the first `connect` and while
   * the session is refused for good; a `disconnect` keeps it.
   */
  readonly userId: string | undefined;
  connectionState: ConnectionState;
  onConnectionStateChange(
    handler: (state: ConnectionState) => void,
  ): Unsubscribe;

  // Channel
  listChannels(params?: ListChannelsParams): Promise<ChannelListPage>;
  getUnreadSummary(params?: UnreadSummaryParams): Promise<UnreadSummary>;
  getChannel(channelId: string): Promise<Channel>;
  /** Rejects with ChannelFullError when the participants exceed the limit. */
  createChannel(params: CreateChannelParams): Promise<Channel>;
  updateChannel(
    channelId: string,
    params: UpdateChannelParams,
  ): Promise<Channel>;
  /**
   * Rejects with ChannelFullError when the channel already has its most
   * members; re-adding a current member succeeds.
   */
  addParticipant(
    channelId: string,
    params: AddParticipantParams,
  ): Promise<void>;
  removeParticipant(channelId: string, userId: string): Promise<void>;

  // Messages
  sendMessage(channelId: string, params: SendMessageParams): PendingMessage;
  updateMessage(
    channelId: string,
    messageId: number,
    params: UpdateMessageParams,
  ): Promise<Message>;
  deleteMessage(channelId: string, messageId: number): Promise<void>;
  getMessages(
    channelId: string,
    params: GetMessagesParams,
  ): Promise<{ messages: Message[]; hasMore: boolean }>;
  searchMessages(channelId: string, query: string): Promise<Message[]>;

  // Read receipts
  /** Sent at once, or (the newest per channel) once connected again. */
  markAsRead(channelId: string, lastReadMsgId: number): void;
  getReadReceipts(
    channelId: string,
  ): Promise<Array<{ userId: string; lastReadMsgId: number }>>;

  // Offline push (docs/push-notifications.md)
  /**
   * Has new messages pushed to this device while the user has no open
   * connection. Call it after every sign-in and whenever Firebase replaces
   * the token; the device then belongs to the signed-in user alone.
   */
  registerPushDevice(device: PushDevice): Promise<void>;
  /** Call it before signing the user out, while the session still works. */
  unregisterPushDevice(token: string): Promise<void>;

  // Typing (ephemeral, fire-and-forget; dropped when not connected)
  startTyping(channelId: string): void;
  stopTyping(channelId: string): void;

  // Streams (ephemeral, fire-and-forget; dropped when not connected)
  streamMessage(
    channelId: string,
    streamId: string,
    kind: StreamKind,
    text: string,
  ): void;
  endStream(channelId: string, streamId: string, status: StreamEndStatus): void;

  // Card Actions (acknowledged; rejected rather than queued when not connected)
  sendCardAction(
    channelId: string,
    messageId: number,
    action: string,
    data: Record<string, unknown>,
  ): Promise<void>;

  // Events
  onAuthError(handler: (error: AuthError) => void): Unsubscribe;
  /**
   * The signed-in identity ended: `connect` named another one (`switched`:
   * another user, or the same user id in another Application), the session
   * was refused for good (`unauthorized`), or someone connected after that
   * refusal (`signed_in`). Whatever was loaded for it (messages, a channel,
   * receipts, signed URLs) belongs to nobody now and must be dropped;
   * requests it had in flight reject with RequestSupersededError. After
   * `unauthorized` every request rejects with AuthError without reaching the
   * gateway, so load again on `switched` and `signed_in` only. An explicit
   * `disconnect` and a reconnect keep the identity.
   */
  onIdentityReset(handler: (reason: IdentityReset) => void): Unsubscribe;
  /**
   * How many identities have ended (see `onIdentityReset`). Data loaded
   * under an older value belongs to a previous identity, also for a holder
   * that was not subscribed when it ended.
   */
  readonly identityEpoch: number;
  /**
   * Error frames that answer no pending send of this client (a 4029 on
   * typing, say), messages that are no frame this client knows (an unknown
   * type from a newer gateway, or a known type with missing fields), and the
   * stored sends of the identity no run could send, removed when it signed
   * in (`StoredSendsDiscardedError`). Diagnostics: none fails a call.
   */
  onProtocolError(
    handler: (
      error: ProtocolError | FrameDecodeError | StoredSendsDiscardedError,
    ) => void,
  ): Unsubscribe;
  onChannelCapabilities(
    handler: (channelId: string, capabilities: ClientAction[]) => void,
  ): Unsubscribe;
  onMessage(handler: (message: Message) => void): Unsubscribe;
  onMessagesRefreshed(handler: (refresh: MessagesRefresh) => void): Unsubscribe;
  onMessageUpdated(handler: (update: MessageUpdate) => void): Unsubscribe;
  onMessageDeleted(
    handler: (channelId: string, messageId: number) => void,
  ): Unsubscribe;
  onTypingUpdate(
    handler: (channelId: string, userId: string, isTyping: boolean) => void,
  ): Unsubscribe;
  onStreamUpdated(handler: (update: StreamUpdate) => void): Unsubscribe;
  onStreamEnded(handler: (end: StreamEnd) => void): Unsubscribe;
  /** Local idle cleanup, independent of a server stream-ending event. */
  onStreamExpired(handler: (stream: StreamIdentity) => void): Unsubscribe;
  onCardActioned(handler: (event: CardActionEvent) => void): Unsubscribe;
  onPresenceUpdate(
    handler: (userId: string, status: PresenceStatus) => void,
  ): Unsubscribe;
  onReadUpdate(
    handler: (channelId: string, userId: string, lastReadMsgId: number) => void,
  ): Unsubscribe;
  onParticipantJoined(
    handler: (channelId: string, participant: Participant) => void,
  ): Unsubscribe;
  onParticipantLeft(
    handler: (channelId: string, userId: string) => void,
  ): Unsubscribe;
  /**
   * A participant's stored role or metadata changed. `participant` is the
   * participant as stored now (so `isAgent` follows its metadata); its
   * `isOnline` is not part of the event.
   */
  onParticipantUpdated(
    handler: (
      channelId: string,
      userId: string,
      role: string,
      participant: Participant,
    ) => void,
  ): Unsubscribe;
  onConnectionClosing(handler: (reason: string) => void): Unsubscribe;
  /**
   * A channel was loaded over REST for the signed-in identity, with its
   * participants and the profiles the gateway returned for them. A request
   * superseded by an identity change announces nothing.
   */
  onChannelLoaded(handler: (channel: Channel) => void): Unsubscribe;
}
