// Client: `createKithwireClient` is the browser's. A host that brings its own
// transport or storage root builds `ChatClientImpl` from @kithwire/chat-core.
export { createKithwireClient } from "./client/create-kithwire-client";
export type { KithwireClientOptions } from "@kithwire/chat-core";
export { HttpClient } from "@kithwire/chat-core";

// Cache
export {
  LocalStorageCacheAdapter,
  MemoryCacheAdapter,
} from "./cache/LocalStorageCacheAdapter";
export type {
  LocalStorageCacheAdapterOptions,
  StorageFailure,
} from "./cache/LocalStorageCacheAdapter";

// Provider
export {
  KithwireChatProvider,
  useKithwireChatContext,
  useOptionalKithwireChatContext,
  CardRegistryContext,
} from "./providers/KithwireChatProvider";
export type { KithwireChatProviderProps } from "./providers/KithwireChatProvider";

// Display names
export { useUserNames } from "./hooks/useUserNames";
export type { UserNameLookup } from "./providers/user-names";
export type { UserNameResolver } from "@kithwire/chat-core";

// Cards
export { CardRegistry } from "./components/cards/CardRegistry";
export type {
  CardRenderProps,
  CardRenderer,
  CardActionHandler,
  LegacyCardActionHandler,
} from "./components/cards/types";
export {
  buildCardRenderProps,
  CardActionError,
  isVisibleTo,
  parseActionOptions,
  parseWebUrl,
  isHttpUrl,
} from "@kithwire/chat-core";
export type {
  BuildCardRenderPropsInput,
  CardActionOption,
  CardActionRefusal,
  WebUrl,
} from "@kithwire/chat-core";
export {
  AGENT_REASONING_KEY,
  AGENT_ACTIVITY_KEY,
  getAgentExtras,
  resolveAgentRenderer,
} from "./components/cards/agent-renderers";
export type {
  AgentRendererKey,
  AgentRenderProps,
  AgentRenderer,
  AgentExtras,
} from "./components/cards/agent-renderers";

// Streams (ephemeral placeholders; see )
export {
  isStreamPlaceholder,
  selectActiveStreams,
  parseStreamActivity,
  shouldClearStreams,
} from "@kithwire/chat-core";
export type { StreamSnapshot } from "@kithwire/chat-core";

// Hooks
export { useKithwireChat } from "./hooks/useKithwireChat";
export { useConnectionState } from "./hooks/useConnectionState";
export { useChannel } from "./hooks/useChannel";
export { useChannels } from "./hooks/useChannels";
export type { UseChannelsResult } from "./hooks/useChannels";
export { useTotalUnreadCount } from "./hooks/useTotalUnreadCount";
export type { UseTotalUnreadCountResult } from "./hooks/useTotalUnreadCount";
export { useMessages } from "./hooks/useMessages";
export { useChannelSender } from "./hooks/useChannelSender";
export { useStreams } from "./hooks/useStreams";
export { useTypingIndicator } from "./hooks/useTypingIndicator";
export { useReadReceipts } from "./hooks/useReadReceipts";
export { usePresence } from "./hooks/usePresence";
export { useMessageSearch } from "./hooks/useMessageSearch";
export { useUpload } from "./hooks/useUpload";

// Components
export { KithwireChannel } from "./components/KithwireChannel/index";
export type {
  KithwireChannelComposerProps,
  KithwireChannelProps,
} from "./components/KithwireChannel/index";
export { KithwireChannelList } from "./components/channel-list";
export type {
  KithwireChannelListItemMeta,
  KithwireChannelListProps,
} from "./components/channel-list";
export { ChatUI } from "./components/ChatUI/index";
export type { ChatUIProps } from "./components/ChatUI/index";
export { InfiniteList } from "./components/InfiniteList/index";
export { MessageContent } from "./components/MessageContent/index";
export { TextMessage } from "./components/MessageContent/TextMessage";
export { FileMessage } from "./components/MessageContent/FileMessage";
export { ImageMessage } from "./components/MessageContent/ImageMessage";
export { SystemMessage } from "./components/MessageContent/SystemMessage";
export { CustomCardMessage } from "./components/MessageContent/CustomCardMessage";
export { UnknownMessage } from "./components/MessageContent/UnknownMessage";
export { ReasoningPanel } from "./components/MessageContent/ReasoningPanel";
export { ActivityList } from "./components/MessageContent/ActivityList";
export { AgentBadge } from "./components/AgentBadge";
export { MessageInput } from "./components/MessageInput/index";
export { ChatHeader } from "./components/ChatHeader/index";
export { ConnectionStatus } from "./components/ConnectionStatus/index";
export { DateSeparator } from "./components/DateSeparator";
export { TypingIndicatorBubble } from "./components/TypingIndicatorBubble";
export { ScrollToBottomButton } from "./components/ScrollToBottomButton";
export { UnreadCount } from "./components/UnreadCount";
export { Avatar } from "./components/Avatar";
export { Modal } from "./components/Modal";
export { FileViewer } from "./components/FileViewer";
export { ContextMenu } from "./components/ContextMenu";
export { PlaceholderEmpty, PlaceholderLoading } from "./components/PlaceHolder";

// Theme
export type { WebTheme } from "./theme/types";

// Re-exports from core
export {
  CHANNEL_LIST_PAGE_DEFAULT,
  CHANNEL_LIST_PAGE_MAX,
  CHANNEL_UNREAD_CAP,
  calcMessageGrouping,
  formatChannelUnreadBadge,
  formatUnreadTotalBadge,
  getMessageType,
  getCardActions,
  newestReadableId,
  readByOthersUpTo,
  resolveChannelTitle,
} from "@kithwire/chat-core";
export type {
  CardActionRecord,
  CardActionEvent,
  ChatClient,
  Channel,
  ChannelSummary,
  ChannelListPage,
  ChannelListSnapshot,
  ChannelListControllerOptions,
  ListChannelsParams,
  UnreadSummary,
  UnreadSummaryParams,
  UnreadSummarySnapshot,
  UnreadSummaryControllerOptions,
  Message,
  Participant,
  ConnectionState,
  SendMessageParams,
  PendingMessage,
  CacheStorage,
  SendingStatus,
  StreamUpdate,
  StreamEnd,
  StreamKind,
  StreamEndStatus,
  StreamActivityItem,
  StreamActivityStatus,
} from "@kithwire/chat-core";

export type { ChatClientOptions, CacheOptions } from "@kithwire/chat-core";

// Errors: every class the client rejects with, so hosts can tell them apart.
export {
  AuthError,
  ChannelFullError,
  ConnectionClosedError,
  ErrorCodes,
  FrameDecodeError,
  HttpResponseError,
  InvalidPayloadError,
  NotConnectedError,
  ProtocolError,
  RequestCancelledError,
  RequestSupersededError,
  SendExpiredError,
  StoredSendsDiscardedError,
  TimeoutError,
} from "@kithwire/chat-core";
export type { ErrorCode, IdentityReset } from "@kithwire/chat-core";

// The host's logout: removes the unanswered sends stored for a user.
export { clearStoredSends } from "@kithwire/chat-core";
export type { StorageIdentity } from "@kithwire/chat-core";

export { ActionCard } from "./components/cards/ActionCard";
export { LinkPreviewCard } from "./components/cards/LinkPreviewCard";

export { builtinCardRenderers } from "./components/cards/builtins";

export { LocalizationProvider, useLocalization } from "./localization/provider";
export type { ChatStringSet } from "./localization/types";
export { EnglishStringSet } from "./localization/en";
export { KithwireIcon } from "./components/KithwireIcon";
export type { KithwireIconName } from "./components/KithwireIcon";

export { StandardThemes, createStandardTheme } from "./theme/standard";
export type { ThemeAppearance } from "./theme/standard";
