import type { ClientAction } from "../protocol/client-actions";
import type { PresenceStatus } from "../protocol/frames";
import type {
  AuthError,
  CardActionEvent,
  Channel,
  ChannelListPage,
  ChatClient,
  ChatClientOptions,
  ConnectionState,
  GetMessagesParams,
  ListChannelsParams,
  Message,
  MessagesRefresh,
  MessageUpdate,
  Participant,
  FrameDecodeError,
  IdentityReset,
  ProtocolError,
  StoredSendsDiscardedError,
  SendFileMessageParams,
  PendingMessage,
  PushDevice,
  SendMessageParams,
  StreamEnd,
  StreamUpdate,
  UnreadSummary,
  UnreadSummaryParams,
  UploadUrlParams,
  UploadUrlResponse,
} from "../index";

/** Events a ChatClient pushes to its subscribers, with their arguments. */
export interface FakeClientEvents {
  connectionState: [ConnectionState];
  authError: [AuthError];
  identityReset: [IdentityReset];
  capabilities: [string, ClientAction[]];
  message: [Message];
  messagesRefreshed: [MessagesRefresh];
  messageUpdated: [MessageUpdate];
  messageDeleted: [string, number];
  typing: [string, string, boolean];
  streamUpdated: [StreamUpdate];
  streamEnded: [StreamEnd];
  streamExpired: [Omit<StreamEnd, "status">];
  cardActioned: [CardActionEvent];
  presence: [string, PresenceStatus];
  read: [string, string, number];
  participantJoined: [string, Participant];
  participantLeft: [string, string];
  /** Channel, user, role and, when given, the participant as stored now. */
  participantUpdated: [string, string, string, Participant?];
  channelLoaded: [Channel];
  connectionClosing: [string];
  protocolError: [ProtocolError | FrameDecodeError | StoredSendsDiscardedError];
}

/** What the client sent, in order, as a gateway would observe it. */
export type SentByClient =
  | { type: "configure"; options: ChatClientOptions }
  | { type: "connect"; userId: string }
  | { type: "disconnect" }
  | { type: "typing.start"; channelId: string }
  | { type: "typing.stop"; channelId: string }
  | { type: "read"; channelId: string; lastReadMsgId: number }
  | { type: "message.send"; channelId: string; params: SendMessageParams }
  | {
      type: "card.action";
      channelId: string;
      messageId: number;
      action: string;
      data: Record<string, unknown>;
    }
  | { type: "get.messages"; channelId: string; params: GetMessagesParams }
  | { type: "list.channels"; params?: ListChannelsParams }
  | { type: "get.unread.summary"; params?: UnreadSummaryParams }
  | { type: "get.channel"; channelId: string }
  | { type: "push.register"; device: PushDevice }
  | { type: "push.unregister"; token: string }
  | { type: "upload.request"; channelId: string; params: UploadUrlParams }
  | {
      type: "file.send";
      channelId: string;
      params: SendFileMessageParams;
    };

type Handlers = {
  [Event in keyof FakeClientEvents]: Set<
    (...args: FakeClientEvents[Event]) => void
  >;
};

const unanswered = (what: string) => () =>
  Promise.reject(new Error(`FakeChatClient: no answer for ${what}`));

/**
 * A complete in-memory ChatClient for SDK tests: `emit` plays server events,
 * `sent` records what the SDK sent, and the `answer*` fields decide replies.
 */
export class FakeChatClient implements ChatClient {
  /**
   * The signed-in user, whose optimistic messages `sendMessage` creates.
   * Assign another before emitting `identityReset` to play a switch.
   */
  constructor(public userId = "u1") {}

  connectionState: ConnectionState = "disconnected";
  /** Counts the `identityReset` events emitted, as a client counts ended identities. */
  identityEpoch = 0;
  readonly sent: SentByClient[] = [];

  answerConnect: (userId: string) => Promise<void> = async () => {};
  answerGetMessages: (
    channelId: string,
    params: GetMessagesParams,
  ) => Promise<{ messages: Message[]; hasMore: boolean }> = async () => ({
    messages: [],
    hasMore: false,
  });
  answerSearch: (channelId: string, query: string) => Promise<Message[]> =
    async () => [];
  answerReadReceipts: (
    channelId: string,
  ) => Promise<Array<{ userId: string; lastReadMsgId: number }>> =
    async () => [];
  answerCardAction: (messageId: number, action: string) => Promise<void> =
    async () => {};
  answerSend: (local: Message, params: SendMessageParams) => Promise<Message> =
    async (local) => ({
      ...local,
      sendingStatus: "sent",
    });
  answerListChannels: (
    params?: ListChannelsParams,
  ) => Promise<ChannelListPage> = async () => ({
    channels: [],
    nextCursor: null,
  });
  answerUnreadSummary: (
    params?: UnreadSummaryParams,
  ) => Promise<UnreadSummary> = async () => ({
    unreadChannels: 0,
    unreadMessages: 0,
    capped: false,
  });
  answerGetChannel: (channelId: string) => Promise<Channel> =
    unanswered("getChannel");
  answerUploadUrl: (
    channelId: string,
    params: UploadUrlParams,
  ) => Promise<UploadUrlResponse> = unanswered("requestUpload");
  answerFileMessage: (
    channelId: string,
    params: SendFileMessageParams,
  ) => Promise<Message> = unanswered("sendFileMessage");

  private readonly handlers: Handlers = {
    connectionState: new Set(),
    authError: new Set(),
    identityReset: new Set(),
    capabilities: new Set(),
    message: new Set(),
    messagesRefreshed: new Set(),
    messageUpdated: new Set(),
    messageDeleted: new Set(),
    typing: new Set(),
    streamUpdated: new Set(),
    streamEnded: new Set(),
    streamExpired: new Set(),
    cardActioned: new Set(),
    presence: new Set(),
    read: new Set(),
    participantJoined: new Set(),
    participantLeft: new Set(),
    participantUpdated: new Set(),
    channelLoaded: new Set(),
    connectionClosing: new Set(),
    protocolError: new Set(),
  };

  /** Deliver a server event to every current subscriber. */
  emit<Event extends keyof FakeClientEvents>(
    event: Event,
    ...args: FakeClientEvents[Event]
  ): void {
    if (event === "connectionState")
      this.connectionState = args[0] as ConnectionState;
    if (event === "identityReset") this.identityEpoch += 1;
    for (const handler of this.handlers[event]) handler(...args);
  }

  /** Number of live subscriptions to `event`, to prove a hook unsubscribed. */
  subscribers(event: keyof FakeClientEvents): number {
    return this.handlers[event].size;
  }

  private on<Event extends keyof FakeClientEvents>(
    event: Event,
    handler: (...args: FakeClientEvents[Event]) => void,
  ) {
    this.handlers[event].add(handler);
    return () => {
      this.handlers[event].delete(handler);
    };
  }

  requestUpload(channelId: string, params: UploadUrlParams) {
    this.sent.push({ type: "upload.request", channelId, params });
    return this.answerUploadUrl(channelId, params);
  }
  sendFileMessage(channelId: string, params: SendFileMessageParams) {
    this.sent.push({ type: "file.send", channelId, params });
    return this.answerFileMessage(channelId, params);
  }
  configure(options: ChatClientOptions) {
    this.sent.push({ type: "configure", options });
  }
  connect(userId: string) {
    this.sent.push({ type: "connect", userId });
    return this.answerConnect(userId);
  }
  async disconnect() {
    this.sent.push({ type: "disconnect" });
  }
  onConnectionStateChange(handler: (state: ConnectionState) => void) {
    return this.on("connectionState", handler);
  }
  /** The channels answered so far, as a gateway knows what it stores. */
  private readonly channels = new Map<string, Channel>();

  listChannels(params?: ListChannelsParams) {
    this.sent.push({ type: "list.channels", params });
    return this.answerListChannels(params);
  }
  getUnreadSummary(params?: UnreadSummaryParams) {
    this.sent.push({ type: "get.unread.summary", params });
    return this.answerUnreadSummary(params);
  }
  async registerPushDevice(device: PushDevice) {
    this.sent.push({ type: "push.register", device });
  }
  async unregisterPushDevice(token: string) {
    this.sent.push({ type: "push.unregister", token });
  }
  async getChannel(channelId: string) {
    this.sent.push({ type: "get.channel", channelId });
    const epoch = this.identityEpoch;
    const channel = await this.answerGetChannel(channelId);
    this.channels.set(channelId, channel);
    // Like the client: an answer for an identity that ended announces nothing.
    if (epoch === this.identityEpoch) this.emit("channelLoaded", channel);
    return channel;
  }
  onChannelLoaded(handler: (channel: Channel) => void) {
    return this.on("channelLoaded", handler);
  }

  /** The stored participant with its new role, as `participant.updated` carries it. */
  private updatedParticipant(
    channelId: string,
    userId: string,
    role: string,
  ): Participant {
    const known = this.channels
      .get(channelId)
      ?.participants.find((participant) => participant.userId === userId);
    return known
      ? { ...known, role }
      : {
          userId,
          role,
          metadata: {},
          joinedAt: new Date(0).toISOString(),
          isOnline: false,
          isAgent: false,
        };
  }
  createChannel = unanswered("createChannel");
  updateChannel = unanswered("updateChannel");
  addParticipant = unanswered("addParticipant");
  removeParticipant = unanswered("removeParticipant");
  sendMessage(channelId: string, params: SendMessageParams): PendingMessage {
    this.sent.push({ type: "message.send", channelId, params });
    const sends = this.sent.filter((sent) => sent.type === "message.send");
    const localMessage: Message = {
      id: 0,
      channelId,
      senderId: this.userId,
      type: params.type ?? "text",
      content: params.content,
      metadata: params.metadata ?? {},
      customType: params.customType,
      clientMsgId: params.clientMsgId ?? `local-${sends.length}`,
      parentId: params.parentId,
      isDeleted: false,
      // The real client stamps the two separately, so they differ.
      createdAt: "2026-10-03T00:00:09.000Z",
      updatedAt: "2026-10-03T00:00:09.001Z",
      sendingStatus: "pending",
    };
    return { localMessage, promise: this.answerSend(localMessage, params) };
  }
  updateMessage = unanswered("updateMessage");
  deleteMessage = unanswered("deleteMessage");
  getMessages(channelId: string, params: GetMessagesParams) {
    this.sent.push({ type: "get.messages", channelId, params });
    return this.answerGetMessages(channelId, params);
  }
  searchMessages(channelId: string, query: string) {
    return this.answerSearch(channelId, query);
  }
  markAsRead(channelId: string, lastReadMsgId: number) {
    this.sent.push({ type: "read", channelId, lastReadMsgId });
  }
  getReadReceipts(channelId: string) {
    return this.answerReadReceipts(channelId);
  }
  startTyping(channelId: string) {
    this.sent.push({ type: "typing.start", channelId });
  }
  stopTyping(channelId: string) {
    this.sent.push({ type: "typing.stop", channelId });
  }
  streamMessage() {}
  endStream() {}
  sendCardAction(
    channelId: string,
    messageId: number,
    action: string,
    data: Record<string, unknown>,
  ) {
    this.sent.push({ type: "card.action", channelId, messageId, action, data });
    return this.answerCardAction(messageId, action);
  }
  onAuthError(handler: (error: AuthError) => void) {
    return this.on("authError", handler);
  }
  onIdentityReset(handler: (reason: IdentityReset) => void) {
    return this.on("identityReset", handler);
  }
  onChannelCapabilities(
    handler: (channelId: string, values: ClientAction[]) => void,
  ) {
    return this.on("capabilities", handler);
  }
  onMessage(handler: (message: Message) => void) {
    return this.on("message", handler);
  }
  onMessagesRefreshed(handler: (refresh: MessagesRefresh) => void) {
    return this.on("messagesRefreshed", handler);
  }
  onMessageUpdated(handler: (update: MessageUpdate) => void) {
    return this.on("messageUpdated", handler);
  }
  onMessageDeleted(handler: (channelId: string, messageId: number) => void) {
    return this.on("messageDeleted", handler);
  }
  onTypingUpdate(
    handler: (channelId: string, userId: string, isTyping: boolean) => void,
  ) {
    return this.on("typing", handler);
  }
  onStreamUpdated(handler: (update: StreamUpdate) => void) {
    return this.on("streamUpdated", handler);
  }
  onStreamEnded(handler: (end: StreamEnd) => void) {
    return this.on("streamEnded", handler);
  }
  onStreamExpired(handler: (stream: Omit<StreamEnd, "status">) => void) {
    return this.on("streamExpired", handler);
  }
  onCardActioned(handler: (event: CardActionEvent) => void) {
    return this.on("cardActioned", handler);
  }
  onPresenceUpdate(handler: (userId: string, status: PresenceStatus) => void) {
    return this.on("presence", handler);
  }
  onReadUpdate(
    handler: (channelId: string, userId: string, lastReadMsgId: number) => void,
  ) {
    return this.on("read", handler);
  }
  onParticipantJoined(
    handler: (channelId: string, participant: Participant) => void,
  ) {
    return this.on("participantJoined", handler);
  }
  onParticipantLeft(handler: (channelId: string, userId: string) => void) {
    return this.on("participantLeft", handler);
  }
  onParticipantUpdated(
    handler: (
      channelId: string,
      userId: string,
      role: string,
      participant: Participant,
    ) => void,
  ) {
    return this.on("participantUpdated", (channelId, userId, role, stored) =>
      handler(
        channelId,
        userId,
        role,
        stored ?? this.updatedParticipant(channelId, userId, role),
      ),
    );
  }
  onConnectionClosing(handler: (reason: string) => void) {
    return this.on("connectionClosing", handler);
  }
  onProtocolError(
    handler: (
      error: ProtocolError | FrameDecodeError | StoredSendsDiscardedError,
    ) => void,
  ) {
    return this.on("protocolError", handler);
  }
}

/** A promise with its resolve/reject exposed, to control reply timing. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
