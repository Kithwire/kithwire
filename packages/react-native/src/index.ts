// Client: `createKithwireClient` is React Native's. A host that brings its own
// transport or storage root builds `ChatClientImpl` from @kithwire/chat-core.
export { createKithwireClient } from "./client/create-kithwire-client";
export type { KithwireClientOptions } from "@kithwire/chat-core";
export { HttpClient } from "@kithwire/chat-core";
export {
  messageReducer,
  appendCardAction,
  isStreamPlaceholder,
  getStreamSnapshot,
  isStreamActivityItems,
  parseStreamActivity,
} from "@kithwire/chat-core";
export type { MessageAction, StreamSnapshot } from "@kithwire/chat-core";

// Cache
export { MMKVCacheAdapter } from "./cache/MMKVCacheAdapter";
export type { MMKVLike } from "./cache/MMKVCacheAdapter";
export { MessageCache } from "./cache/message-cache";
export type { CorruptCacheHandler } from "./cache/message-cache";
export { MemoryCacheAdapter } from "@kithwire/chat-core";

// Connected channel, and the Fragment / Module pattern under it
export { KithwireChannel } from "./components/KithwireChannel";
export type { KithwireChannelProps } from "./components/KithwireChannel";
export { KithwireChannelList } from "./components/KithwireChannelList";
export type { KithwireChannelListProps } from "./components/KithwireChannelList";
export { createChatFragment } from "./fragment/createChatFragment";
export type { ChatBehaviorProps, ChatFragmentProps } from "./fragment/types";
export type {
  ChatModule,
  ChatHeaderProps,
  ChatMessageListProps,
  ChatInputProps,
  ComposerEdit,
  MessageRenderProps,
} from "./modules/types";
// Default modules: the built-ins createChatFragment uses, exported so hosts
// can compose or wrap them against the ChatHeaderProps / ChatMessageListProps
// / ChatInputProps contracts.
export { DefaultChatHeader } from "./modules/Header";
export { DefaultMessageList } from "./modules/MessageList";
export { DefaultChatInput } from "./modules/Input";

// Providers: `KithwireChatProvider` is the one to mount. `ChatProvider` is its
// connection layer alone, for hosts that bring their own theme and strings.
export { KithwireChatProvider } from "./providers/KithwireChatProvider";
export type { KithwireChatProviderProps } from "./providers/KithwireChatProvider";
export {
  ChatProvider,
  useKithwireChatContext,
  useOptionalKithwireChatContext,
} from "./providers/ChatProvider";
export type { ChatProviderProps } from "./providers/ChatProvider";

// Display names
export { useUserNames } from "./hooks/useUserNames";
export type { UserNameLookup } from "./providers/user-names";
export type { UserNameResolver } from "@kithwire/chat-core";
export { ThemeProvider, useTheme } from "./providers/ThemeProvider";
export {
  PlatformServiceProvider,
  usePlatformServices,
} from "./providers/PlatformServiceProvider";
export { DialogProvider, useDialog } from "./providers/DialogProvider";
export { LocalizationProvider, useLocalization } from "./localization/provider";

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
export { useStreams, selectActiveStreams } from "./hooks/useStreams";
export { useTypingIndicator } from "./hooks/useTypingIndicator";
export { useReadReceipts } from "./hooks/useReadReceipts";
export { usePresence } from "./hooks/usePresence";
export { useMessageSearch } from "./hooks/useMessageSearch";
export { useUpload } from "./hooks/useUpload";

// Components
export { MessageRenderer } from "./components/messages/MessageRenderer";
export { TextBubble } from "./components/messages/TextBubble";
export { isRtlParagraph } from "./components/messages/rtl";
export { useFontScale, useFontScaleKey } from "./theme/use-font-scale";
export {
  FileBubble,
  ImageBubble,
  VideoBubble,
} from "./components/messages/FileBubble";
export { SystemMessage } from "./components/messages/SystemMessage";
export { CustomCardBubble } from "./components/messages/CustomCardBubble";
export { UnknownMessage } from "./components/messages/UnknownMessage";
export { MessageStatus } from "./components/messages/MessageStatus";
export { TypingIndicator } from "./components/indicators/TypingIndicator";
export { ReadReceipt } from "./components/indicators/ReadReceipt";
export { ConnectionStatusBanner } from "./components/indicators/ConnectionStatusBanner";
export { UploadErrorNotice } from "./components/indicators/UploadErrorNotice";
export { MessageDateSeparator } from "./components/separators/MessageDateSeparator";
export { ReasoningPanel } from "./components/messages/ReasoningPanel";
export { ActivityList } from "./components/messages/ActivityList";
export { AgentStreamExtras } from "./components/messages/AgentStreamExtras";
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
  resolveAgentRenderer,
  resolveAgentExtras,
} from "./components/cards/agent-renderers";
export type { AgentExtras } from "./components/cards/agent-renderers";

// Theming
export type {
  ChatTheme,
  ChatThemePalette,
  ChatThemeRadius,
  ChatThemeSpacing,
  ChatThemeTypography,
  DeepPartial,
} from "./theme/types";

// Localization
export { EnglishStringSet } from "./localization/en";
export type { ChatStringSet } from "./localization/types";

// Platform Services
export type {
  PlatformServices,
  FileServiceInterface,
  ClipboardServiceInterface,
  MediaServiceInterface,
  NotificationServiceInterface,
  PickedFile,
  PickResult,
} from "./platform/types";
export { createNativeFileService } from "./platform/createNativeFileService";
export { createNativeClipboardService } from "./platform/createNativeClipboardService";
export { createNativeMediaService } from "./platform/createNativeMediaService";
export { createNativeNotificationService } from "./platform/createNativeNotificationService";
export { NativeModuleUnavailableError } from "./platform/native-module";

// Re-exports from core
export {
  calcMessageGrouping,
  formatChannelUnreadBadge,
  formatUnreadTotalBadge,
  getMessageType,
  getCardActions,
  newestReadableId,
  parseKithwirePush,
  readByOthersUpTo,
  resolveChannelTitle,
} from "@kithwire/chat-core";
export type {
  KithwirePush,
  PushDevice,
  PushPlatform,
} from "@kithwire/chat-core";
export type {
  CardActionRecord,
  CardActionEvent,
  ChatClient,
  Channel,
  ChannelSummary,
  ChannelListPage,
  ListChannelsParams,
  UnreadSummary,
  UnreadSummaryParams,
  ChannelListControllerOptions,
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

export { AttachmentBubble } from "./components/messages/AttachmentBubble";

export { builtinCardRenderers } from "./components/cards/builtins";
export { KithwireIcon } from "./components/icons/KithwireIcon";
export { AgentBadge } from "./components/AgentBadge";
export { Avatar } from "./components/Avatar";

export { StandardThemes, createStandardTheme } from "./theme/standard";
export type { ThemeAppearance } from "./theme/standard";
