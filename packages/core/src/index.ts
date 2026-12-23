// Types
export type {
  Channel,
  ChannelSummary,
  ChannelListPage,
  ListChannelsParams,
  UnreadSummary,
  UnreadSummaryParams,
  Participant,
  CreateChannelParams,
  UpdateChannelParams,
  AddParticipantParams,
} from "./types/channel";
export type {
  Message,
  MessageUpdate,
  MessagesRefresh,
  Attachment,
  SendMessageParams,
  UpdateMessageParams,
  PendingMessage,
  GetMessagesParams,
  SendingStatus,
  UploadUrlParams,
  UploadUrlResponse,
  FileAttachmentParams,
  SendFileMessageParams,
  MessageType,
  SendableMessageType,
} from "./types/message";
export { MESSAGE_TYPES, SENDABLE_MESSAGE_TYPES } from "./types/message";
export type { StreamUpdate, StreamEnd, StreamIdentity } from "./types/stream";
export type { CardActionRecord, CardActionEvent } from "./types/card";
export type { UserInfo } from "./types/user";
export type { Unsubscribe } from "./types/common";

// Transport
export type { Transport, ConnectionState } from "./transport/types";
export { WebSocketTransport } from "./transport/websocket-transport";
export type { WebSocketTransportDeps } from "./transport/websocket-transport";
export { createWebSocket, fromWebSocket } from "./transport/socket";
export type {
  SocketEvents,
  SocketFactory,
  TransportSocket,
} from "./transport/socket";

// Protocol
export type {
  ClientFrame,
  ServerFrame,
  MessageSendFrame,
  MessageAckFrame,
  MessageNewFrame,
  MessageUpdateFrame,
  MessageUpdatedFrame,
  MessageDeleteFrame,
  MessageDeletedFrame,
  TypingStartFrame,
  TypingStopFrame,
  TypingUpdateFrame,
  StreamKind,
  StreamEndStatus,
  StreamActivityStatus,
  StreamActivityItem,
  StreamUpdateFrame,
  StreamEndFrame,
  StreamUpdatedFrame,
  StreamEndedFrame,
  CardActionRecordWire,
  CardActionFrame,
  CardActionedFrame,
  CardAckFrame,
  ReadUpdateFrame,
  ReadUpdatedFrame,
  SyncRequestFrame,
  SyncResponseFrame,
  ConnectionEstablishedFrame,
  ConnectionClosingFrame,
  PresenceUpdateFrame,
  ParticipantJoinedFrame,
  ParticipantLeftFrame,
  ParticipantUpdatedFrame,
  ErrorFrame,
  MessageWire,
  AttachmentWire,
  PresenceStatus,
} from "./protocol/frames";
export {
  PRESENCE_STATUSES,
  STREAM_ACTIVITY_STATUSES,
  STREAM_END_STATUSES,
  STREAM_KINDS,
} from "./protocol/frames";
export { CLIENT_ACTIONS } from "./protocol/client-actions";
export type { ClientAction } from "./protocol/client-actions";
export { ErrorCodes } from "./protocol/errors";
export {
  decodeServerFrame,
  FrameDecodeError,
  SERVER_FRAME_TYPES,
} from "./protocol/decode-server-frame";
export type { FrameDecodeFailure } from "./protocol/decode-server-frame";
export { serverFrameSchemas } from "./protocol/server-frame-schemas";
export type { JsonSchema } from "./protocol/server-frame-schemas";
export type { ErrorCode } from "./protocol/errors";
export { UUID_RE, isUuid } from "./protocol/validation";
export { isWireMessageId, WIRE_ID_PATTERN } from "./protocol/message-id";
export { isWellFormedText } from "./protocol/well-formed-text";
export {
  WS_PROTOCOL,
  WS_TOKEN_PROTOCOL_PREFIX,
} from "./protocol/websocket-protocols";
export {
  SYNC_RECOVERY_CLOSE_CODE,
  syncRecoveryChannel,
  syncRecoveryReason,
} from "./protocol/sync-recovery";
export {
  CHANNEL_LIST_PAGE_DEFAULT,
  CHANNEL_LIST_PAGE_MAX,
  CHANNEL_UNREAD_CAP,
  CLIENT_FRAME_MAX_BYTES,
  DEFAULT_STREAM_IDLE_MS,
  MESSAGE_CONTENT_MAX,
  MESSAGE_PAGE_MAX,
  METADATA_MAX_BYTES,
  METADATA_MAX_DEPTH,
  STREAM_ACTIVITY_ID_MAX,
  STREAM_ACTIVITY_LABEL_MAX,
  STREAM_ACTIVITY_MAX_ITEMS,
  STREAM_REASONING_MAX,
  STREAM_TEXT_MAX,
  SYNC_BATCH_MAX,
} from "./protocol/limits";

// Client
export { createKithwireClient } from "./client/create-kithwire-client";
export type {
  CoreKithwireClientOptions,
  KithwireClientOptions,
} from "./client/create-kithwire-client";
export { gatewayRoot } from "./client/gateway-url";
export { ChatClientImpl } from "./client/chat-client-impl";
export { HttpClient, HttpResponseError } from "./client/http";
export type { HttpClientOptions } from "./client/http";
export type { IdentityReset } from "./client/chat-events";
export type { ClientDeps, Timers, TimerHandle } from "./client/deps";
export type { ChatClient } from "./client/types";
export { nextMessageState } from "./client/message-state";
export { reconcileRecoveryMessages } from "./client/reconcile-recovery";

// Message collection (one channel's list, shared by both SDKs)
export * from "./collection/index";
export type { MessageStateEvent } from "./client/message-state";
export {
  CONNECTION_EVENTS,
  nextConnectionState,
} from "./client/connection-state";
export type { ConnectionEvent } from "./client/connection-state";
export {
  normalizeMessage,
  normalizeUploadUrlResponse,
  normalizeChannel,
  normalizeChannelSummary,
  normalizeChannelListPage,
  normalizeUnreadSummary,
  normalizeMessageId,
  getCardActions,
} from "./client/normalize";

// PubSub
export { createPubSub } from "./pubsub/index";
export type { PubSub, PubSubHandler } from "./pubsub/index";

// Offline Queue
export { OfflineQueue } from "./queue/offline-queue";
export type {
  OfflineQueueDeps,
  QueuedMessage,
  SendIdentity,
} from "./queue/offline-queue";

// Storage
export type { CacheStorage } from "./storage/types";
export { clearStoredSends, storageScope } from "./storage/kithwire-keys";
export type { StorageIdentity } from "./storage/kithwire-keys";
export { MemoryCacheAdapter } from "./storage/memory-cache-adapter";

// Utils
export { calcMessageGrouping, isSameLocalDay } from "./utils/message-grouping";
export type { MessageGrouping } from "./utils/message-grouping";
export { getMessageType } from "./utils/message-type";
export type { ResolvedMessageType } from "./utils/message-type";

export type { ChatClientOptions, CacheOptions } from "./client/options";
export { DEFAULT_CLIENT_OPTIONS, resolveClientOptions } from "./client/options";

export { AuthError } from "./client/auth-error";
export {
  ChannelFullError,
  ConnectionClosedError,
  InvalidPayloadError,
  NotConnectedError,
  ProtocolError,
  RequestCancelledError,
  RequestSupersededError,
  SendExpiredError,
  StoredSendsDiscardedError,
  TimeoutError,
} from "./client/errors";
export type { ChannelCapabilitiesFrame } from "./protocol/frames";

// URLs from message data
export { parseWebUrl, isHttpUrl } from "./url/web-url";
export type { WebUrl } from "./url/web-url";

// Offline push
export { parseKithwirePush, PUSH_DATA_KEY } from "./push/push-payload";
export type {
  KithwirePush,
  PushDevice,
  PushPlatform,
} from "./push/push-payload";

// Attachments
export {
  createAttachmentUrls,
  isUsableAttachmentUrl,
} from "./attachments/attachment-urls";
export type {
  AttachmentUrls,
  AttachmentUrlsOptions,
} from "./attachments/attachment-urls";
export { formatFileSize, fileTypeLabel } from "./attachments/file-labels";
export { attachmentKind } from "./attachments/attachment-kind";
export type { AttachmentKind } from "./attachments/attachment-kind";

// Cards
export { isVisibleTo } from "./cards/visibility";
export {
  AGENT_RENDERER_KEYS,
  CardRegistry,
  isAgentRendererKey,
} from "./cards/card-registry";
export {
  buildCardRenderProps,
  CardActionError,
} from "./cards/card-render-props";
export type {
  BuildCardRenderPropsInput,
  CardActionHandler,
  CardActionRefusal,
  CardRenderProps,
  CardRenderer,
  LegacyCardActionHandler,
} from "./cards/card-render-props";
export { parseActionOptions } from "./cards/action-options";
export type { CardActionOption } from "./cards/action-options";

// Timeline
export { buildTimeline, messageKey } from "./timeline/message-timeline";
export type {
  TimelineItem,
  TimelineOptions,
} from "./timeline/message-timeline";

// One channel kept current (useChannel in both SDKs)
export {
  isAccessRefusal,
  trackChannel,
  withLatestMessage,
  withTrackedActivity,
} from "./channel/channel-tracker";
export type {
  ChannelListener,
  ChannelTracking,
} from "./channel/channel-tracker";
export {
  createReadMarker,
  followReadMarker,
  newestReadableId,
  readByOthersUpTo,
} from "./channel/read-state";
export type { ReadMarker } from "./channel/read-state";
export {
  raiseReadPointers,
  trackReadReceipts,
} from "./channel/read-receipts";
export type {
  ReadPointers,
  ReadReceiptsListener,
} from "./channel/read-receipts";

export {
  channelListReducer,
  compareChannelSummaries,
  formatChannelUnreadBadge,
  formatUnreadTotalBadge,
  resolveChannelTitle,
} from "./channel/channel-list-reducer";
export type { ChannelListAction } from "./channel/channel-list-reducer";
export {
  createChannelListController,
  createUnreadSummaryController,
} from "./channel/channel-list-controller";
export type {
  ChannelListController,
  ChannelListControllerOptions,
  ChannelListSnapshot,
  UnreadSummaryController,
  UnreadSummaryControllerOptions,
  UnreadSummarySnapshot,
} from "./channel/channel-list-controller";

// Names for user ids (useUserNames in both SDKs)
export {
  carriedSenderName,
  createUserNames,
  otherUserName,
  userDisplayName,
} from "./names/user-names";
export type {
  LearnedNames,
  UserNameResolver,
  UserNames,
} from "./names/user-names";
