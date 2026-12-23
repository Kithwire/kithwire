import { AuthError } from "./auth-error";
import { resolveClientOptions, type ChatClientOptions } from "./options";
import { StreamExpiry } from "./stream-expiry";
import { PendingAcks } from "./pending-acks";
import { resolveClientDeps, type ClientDeps } from "./deps";
import { createPubSub } from "../pubsub/index";
import { OfflineQueue } from "../queue/offline-queue";
import { HttpClient } from "./http";
import type { ChatClient } from "./types";
import type { PushDevice } from "../push/push-payload";
import type { Transport, ConnectionState } from "../transport/types";
import type {
  Channel,
  ChannelListPage,
  CreateChannelParams,
  ListChannelsParams,
  UnreadSummary,
  UnreadSummaryParams,
  UpdateChannelParams,
  AddParticipantParams,
} from "../types/channel";
import type {
  Message,
  SendMessageParams,
  UpdateMessageParams,
  GetMessagesParams,
  PendingMessage,
  SendFileMessageParams,
  UploadUrlParams,
  UploadUrlResponse,
} from "../types/message";
import type { StreamEndStatus, StreamKind } from "../types/stream";
import { clearKithwireStorage, storageScope } from "../storage/kithwire-keys";
import type { CacheStorage } from "../storage/types";
import { MESSAGE_PAGE_MAX } from "../protocol/limits";
import type { SyncRequestFrame } from "../protocol/frames";
import { buildSyncRequests, SyncCursors } from "./sync-cursors";
import { RecoveryCoordinator } from "./recovery-coordinator";
import type { ChatEvents, IdentityReset } from "./chat-events";
import { ChatEventSource } from "./chat-event-source";
import {
  ConnectionClosedError,
  NotConnectedError,
  ProtocolError,
  RequestSupersededError,
  SendExpiredError,
} from "./errors";
import { ErrorCodes } from "../protocol/errors";
import { checkMessageSend } from "../protocol/message-send-limits";
import { ReadOutbox } from "./read-outbox";
import {
  localMessage,
  messageSendFrame,
  type OutgoingMessage,
} from "./outgoing";
import { type FrameContext, handleServerFrame } from "./frame-handler";
import {
  awaitEstablished,
  obtainToken,
  classifyStoredSession,
  type PendingHandshake,
  websocketUrl,
  writeSessionMeta,
} from "./session";
import { SessionTokens } from "./session-tokens";

/** Who the client is signed in as, and that identity's name in storage. */
interface SignedInIdentity {
  userId: string;
  scope: string;
}

export class ChatClientImpl extends ChatEventSource implements ChatClient {
  private options = resolveClientOptions();
  private transport: Transport;
  private http: HttpClient;
  private offlineQueue: OfflineQueue;
  private reads: ReadOutbox;
  private storage: CacheStorage;
  private _connectionState: ConnectionState = "disconnected";
  private acks: PendingAcks;
  private cursors = new SyncCursors();
  private streams: StreamExpiry;
  private recovery: RecoveryCoordinator;
  private hasConnectedOnce = false;
  /**
   * Set by `connect`, and kept until another identity connects or the session
   * is refused: options given meanwhile describe the next connection only.
   */
  private identity: SignedInIdentity | undefined;
  /** The session was refused for good; only `connect` leaves this state. */
  private refused = false;
  private handshake: PendingHandshake | undefined;
  private applicationId: string | undefined;
  private readonly deps: ClientDeps;
  /** The token every request and reconnect of the identity shares. */
  private readonly tokens: SessionTokens;

  constructor(
    transport: Transport,
    baseUrl: string,
    authTokenProvider: () => Promise<string>,
    storage: CacheStorage,
    options: ChatClientOptions = {},
    deps: Partial<ClientDeps> = {},
  ) {
    const resolved = resolveClientDeps(deps);
    super(createPubSub<ChatEvents>(resolved.reportError));
    this.deps = resolved;
    this.acks = new PendingAcks(
      this.deps.timers,
      () => this.options.timeouts.sendMs,
      (frame) => this.offlineQueue.remove(frame),
    );
    this.streams = new StreamExpiry(
      this.deps.timers,
      () => this.options.timeouts.streamIdleMs,
      (stream) => this.events.publish("stream.expired", stream),
    );
    this.recovery = this.createRecovery();
    this.transport = transport;
    // A token belongs to the identity named when it was asked for; a request
    // before the first connect names none, and its token serves nobody else.
    this.tokens = new SessionTokens(authTokenProvider, () =>
      this.identity
        ? `${this._identityEpoch}|${this.identity.scope}`
        : undefined,
    );
    this.http = new HttpClient(baseUrl, this.tokens.get, {
      onUnauthorized: (error) => {
        this.transport.disconnect();
        this.terminalAuthFailure(error);
      },
      requestGeneration: () => this.requestGeneration,
      identityEpoch: () => this._identityEpoch,
      refused: () => this.refused,
      fetch: this.deps.fetch,
    });
    this.storage = storage;
    this.configure(options);
    this.offlineQueue = new OfflineQueue(storage, {
      now: this.deps.now,
      lifetimeMs: () => this.options.cache.staleThresholdMs,
      reportError: this.deps.reportError,
      reportDiscarded: (error) => this.events.publish("protocol.error", error),
    });
    this.reads = new ReadOutbox(transport);

    this.listen();
  }

  private createRecovery(): RecoveryCoordinator {
    return new RecoveryCoordinator({
      timers: this.deps.timers,
      isConnected: () => this._connectionState === "connected",
      cursorOf: (channelId) => this.cursors.of(channelId),
      fetchLatestPage: (channelId, signal) =>
        this.http.getMessages(channelId, { limit: MESSAGE_PAGE_MAX }, signal),
      publish: (refresh) => this.events.publish("messages.refreshed", refresh),
      syncFrom: (channelId, newestId) => {
        this.cursors.track(channelId, newestId);
        this.requestSync(channelId, newestId);
      },
    });
  }

  private listen(): void {
    const frameContext: FrameContext = {
      events: this.events,
      acks: this.acks,
      queue: this.offlineQueue,
      cursors: this.cursors,
      recovery: this.recovery,
      streams: this.streams,
      requestSync: (channelId, lastMsgId) =>
        this.requestSync(channelId, lastMsgId),
    };
    this.transport.onFrame((frame) => handleServerFrame(frameContext, frame));
    this.transport.onFrameError((error) =>
      this.events.publish("protocol.error", error),
    );
    this.transport.onRecoveryHint((channelId) => this.recovery.hint(channelId));
    this.transport.onStateChange((state) => this.onTransportState(state));
  }

  private requestSync(channelId: string, lastMsgId: number): void {
    this.sendSync({
      type: "sync.request",
      channels: [{ channel_id: channelId, last_msg_id: lastMsgId }],
    });
  }

  private sendSync(request: SyncRequestFrame): void {
    this.cursors.noteRequested(request);
    this.transport.send(request);
  }

  private onTransportState(state: ConnectionState): void {
    // Whatever the socket of a refused session still reports changes nothing.
    if (this.refused) return;
    if (this.hasConnectedOnce && state !== "connected")
      ++this.historyGeneration;
    this.recovery.supersede();
    this._connectionState = state;
    if (state === "unauthorized") this.terminalAuthFailure(new AuthError());
    // Unanswered sends go out again before a subscriber can add its own, so
    // they keep their order and none is written to one connection twice.
    if (state === "connected") this.onConnected();
    this.events.publish("connection.state", state);
    if (state !== "connected") this.onConnectionLost();
  }

  private onConnectionLost(): void {
    this.streams.clearAll();
    this.acks.pauseForReconnect();
  }

  private onConnected(): void {
    this.expireQueuedSends();
    if (this.hasConnectedOnce) {
      const requests = buildSyncRequests({
        cursors: this.cursors.snapshot(),
        recovering: this.recovery.recovering,
        pendingSendChannels: this.acks
          .messageFrames()
          .map((frame) => frame.channel_id),
      });
      for (const request of requests) this.sendSync(request);
      // Queue replay is independent of this bounded, silent history fetch.
      this.recovery.resume();
    }
    this.replayUnacknowledged();
    this.reads.flush();
    this.hasConnectedOnce = true;
  }

  private expireQueuedSends(): void {
    for (const frame of this.offlineQueue.takeExpired())
      this.acks.rejectMessage(frame, new SendExpiredError());
  }

  /**
   * Sends every unanswered message again, in the order they were made: those
   * made offline, those a dropped socket took, and those an earlier run left.
   */
  private replayUnacknowledged(): void {
    for (const frame of this.acks.messageFrames()) this.acks.armMessage(frame);
    this.offlineQueue.flush(this.transport);
  }

  configure(options: ChatClientOptions): void {
    this.options = resolveClientOptions({
      timeouts: { ...this.options.timeouts, ...options.timeouts },
      cache: { ...this.options.cache, ...options.cache },
    });
    // Part of the next connection's identity; the current one keeps its own.
    this.applicationId = options.applicationId ?? this.applicationId;
  }

  get userId(): string | undefined {
    return this.identity?.userId;
  }

  get connectionState(): ConnectionState {
    return this._connectionState;
  }

  get identityEpoch(): number {
    return this._identityEpoch;
  }

  private connectionGeneration = 0;
  private historyGeneration = 0;
  private _identityEpoch = 0;

  // Both explicit lifecycle changes and automatic transport reconnects supersede REST work.
  private get requestGeneration(): number {
    return this.connectionGeneration + this.recovery.generation;
  }

  async connect(userId: string): Promise<void> {
    const next: SignedInIdentity = {
      userId,
      scope: storageScope({
        gatewayUrl: this.http.baseUrl,
        applicationId: this.applicationId,
        userId,
      }),
    };
    const reset = this.resetBy(next);
    if (reset === "switched") {
      this.endSession("identity", new ConnectionClosedError());
      // The previous identity's socket must not carry anything sent meanwhile.
      this.transport.disconnect();
    }
    // Initial REST history is independent of the first socket connection.
    if (this.hasConnectedOnce || reset) ++this.historyGeneration;
    const generation = this.supersedeConnection(new RequestSupersededError());
    const isCurrent = () => generation === this.connectionGeneration;
    this.identity = next;
    // Before the token: a send made while it is on its way is stored at once.
    this.openPersistence(next.scope);
    if (reset) this.beginIdentity(reset);
    const token = await obtainToken(
      () => this.tokens.get(),
      isCurrent,
      (error) => this.terminalAuthFailure(error),
    );
    if (token === undefined || !isCurrent()) throw new RequestSupersededError();
    this.transport.connect(
      websocketUrl(this.http.baseUrl),
      token,
      this.tokens.get,
    );
    this.recovery.setHintsEnabled(true);
    this.handshake = awaitEstablished({
      onFrame: (handler) => this.transport.onFrame(handler),
      onAuthError: (handler) => this.onAuthError(handler),
      timers: this.deps.timers,
      timeoutMs: this.options.timeouts.connectMs,
    });
    await this.handshake.established;
    // connection.established names no attempt: only the current one owns it.
    if (!isCurrent()) throw new RequestSupersededError();
    this.stored(() =>
      writeSessionMeta(this.storage, {
        lastSyncTimestamp: this.deps.now(),
        scope: next.scope,
      }),
    );
  }

  /** Why connecting as `next` ends what was loaded so far, if it does. */
  private resetBy(next: SignedInIdentity): IdentityReset | undefined {
    if (this.refused) return "signed_in";
    return this.identity && this.identity.scope !== next.scope
      ? "switched"
      : undefined;
  }

  /**
   * Tells subscribers that what they loaded belongs to an identity that
   * ended. Nothing else is published between the epoch's change and its
   * report, and the client is already the identity that follows, so what
   * they load in answer is requested, and delivered, as that identity.
   */
  private beginIdentity(reset: IdentityReset): void {
    if (reset === "signed_in") {
      this.refused = false;
      this._connectionState = "disconnected";
      this.events.publish("connection.state", "disconnected");
    }
    ++this._identityEpoch;
    this.events.publish("identity.reset", reset);
  }

  /**
   * Makes every connect() still waiting an obsolete one: its handshake wait
   * rejects with `error`, and it writes nothing. Returns the new generation.
   */
  private supersedeConnection(error: Error): number {
    this.handshake?.cancel(error);
    this.handshake = undefined;
    return ++this.connectionGeneration;
  }

  /** Runs storage work that must not fail the caller; a failure is reported. */
  private stored(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.deps.reportError(error);
    }
  }

  /**
   * Takes over what the identity left in storage: its unanswered sends join
   * the queue, and a cache another identity or an old session wrote is dropped.
   */
  private openPersistence(scope: string): void {
    this.stored(() => {
      const stored = classifyStoredSession(
        this.storage,
        scope,
        this.deps.now(),
        this.options.cache.staleThresholdMs,
      );
      if (stored === "discard") clearKithwireStorage(this.storage);
    });
    this.offlineQueue.open(scope);
  }

  async disconnect(): Promise<void> {
    this.endSession("disconnect", new ConnectionClosedError());
    this.transport.disconnect();
  }

  /**
   * Fails every unacknowledged send with `error` and gives up the ones this
   * client made; sends another client of the identity stored stay stored. A
   * disconnect keeps the user's cursors and cache for their next connection;
   * another identity or a refused session also loses those.
   */
  private endSession(
    end: "disconnect" | "identity" | "unauthorized",
    error: Error,
  ): void {
    ++this.historyGeneration;
    // The next session asks the provider for a token of its own.
    this.tokens.clear();
    this.supersedeConnection(
      end === "unauthorized" ? error : new RequestSupersededError(),
    );
    this.recovery.setHintsEnabled(false);
    this.recovery.reset();
    this.acks.rejectAll(error);
    this.offlineQueue.abandon();
    this.reads.clear();
    this.streams.clearAll();
    if (end === "disconnect") return;
    this.cursors.clear();
    this.hasConnectedOnce = false;
    this.offlineQueue.close();
    this.stored(() => clearKithwireStorage(this.storage));
  }

  listChannels(params?: ListChannelsParams): Promise<ChannelListPage> {
    return this.http.listChannels(params);
  }

  getUnreadSummary(params?: UnreadSummaryParams): Promise<UnreadSummary> {
    return this.http.getUnreadSummary(params);
  }

  registerPushDevice(device: PushDevice): Promise<void> {
    return this.http.registerPushDevice(device);
  }

  unregisterPushDevice(token: string): Promise<void> {
    return this.http.unregisterPushDevice(token);
  }

  getChannel(channelId: string): Promise<Channel> {
    return this.loaded(() => this.http.getChannel(channelId));
  }

  createChannel(params: CreateChannelParams): Promise<Channel> {
    return this.loaded(() => this.http.createChannel(params));
  }

  updateChannel(
    channelId: string,
    params: UpdateChannelParams,
  ): Promise<Channel> {
    return this.loaded(() => this.http.updateChannel(channelId, params));
  }

  /** Announces a channel the gateway answered to the identity that asked. */
  private loaded(request: () => Promise<Channel>): Promise<Channel> {
    const epoch = this.identityEpoch;
    return request().then((channel) => {
      if (epoch === this.identityEpoch)
        this.events.publish("channel.loaded", { channel });
      return channel;
    });
  }

  async addParticipant(
    channelId: string,
    params: AddParticipantParams,
  ): Promise<void> {
    return this.http.addParticipant(channelId, params);
  }

  async removeParticipant(channelId: string, userId: string): Promise<void> {
    const epoch = this.identityEpoch;
    await this.http.removeParticipant(channelId, userId);
    if (epoch === this.identityEpoch && userId === this.userId) {
      this.events.publish("participant.left", { channelId, userId });
    }
  }

  sendMessage(channelId: string, params: SendMessageParams): PendingMessage {
    const inFlight = params.clientMsgId
      ? this.acks.pendingMessage({
          channel_id: channelId,
          client_msg_id: params.clientMsgId,
        })
      : undefined;
    if (inFlight) return inFlight;
    const outgoing: OutgoingMessage = {
      channelId,
      senderId: this.identity?.userId ?? "",
      clientMsgId: params.clientMsgId || this.deps.uuid(),
      ref: this.deps.uuid(),
      sentAt: new Date(this.deps.now()).toISOString(),
      params,
    };
    if (this.refused)
      return {
        localMessage: localMessage(outgoing, "failed"),
        promise: Promise.reject(new AuthError()),
      };
    const built = messageSendFrame(outgoing);
    // Judged, stored and sent as JSON carries it; never stored when no run
    // could send it, as the gateway would refuse it.
    const checked = checkMessageSend(built);
    if (checked.problem !== undefined)
      return {
        localMessage: localMessage(outgoing, "failed"),
        promise: Promise.reject(
          new ProtocolError(ErrorCodes.BAD_REQUEST, checked.problem, built.ref),
        ),
      };
    const { frame } = checked;
    const pending = localMessage(outgoing, "pending");
    const promise = this.acks.trackMessage(frame, pending);
    // Queued until it is answered, so neither a dropped socket nor a restart
    // loses it. A storage that fails is reported and never fails the send.
    this.offlineQueue.enqueue(frame);
    if (this._connectionState === "connected") {
      this.acks.armMessage(frame);
      this.transport.send(frame);
    }
    return { localMessage: pending, promise };
  }

  async updateMessage(
    channelId: string,
    messageId: number,
    params: UpdateMessageParams,
  ): Promise<Message> {
    return this.http.updateMessage(channelId, messageId, params);
  }

  async deleteMessage(channelId: string, messageId: number): Promise<void> {
    return this.http.deleteMessage(channelId, messageId);
  }

  async getMessages(
    channelId: string,
    params: GetMessagesParams,
  ): Promise<{ messages: Message[]; hasMore: boolean }> {
    const generation = this.historyGeneration;
    const result = await this.http.getMessages(channelId, params);
    if (generation !== this.historyGeneration)
      throw new RequestSupersededError();
    for (const msg of result.messages) {
      this.cursors.track(channelId, msg.id);
    }
    return result;
  }

  async searchMessages(channelId: string, query: string): Promise<Message[]> {
    return this.http.searchMessages(channelId, query);
  }

  markAsRead(channelId: string, lastReadMsgId: number): void {
    this.reads.markAsRead(channelId, lastReadMsgId);
  }

  async getReadReceipts(
    channelId: string,
  ): Promise<Array<{ userId: string; lastReadMsgId: number }>> {
    return this.http.getReadReceipts(channelId);
  }

  startTyping(channelId: string): void {
    this.transport.send({ type: "typing.start", channel_id: channelId });
  }

  stopTyping(channelId: string): void {
    this.transport.send({ type: "typing.stop", channel_id: channelId });
  }

  // Streams are ephemeral (): like typing they are neither
  // acknowledged nor queued, so a frame sent while disconnected is dropped.
  streamMessage(
    channelId: string,
    streamId: string,
    kind: StreamKind,
    text: string,
  ): void {
    if (this._connectionState !== "connected") return;
    this.transport.send({
      type: "stream.update",
      channel_id: channelId,
      stream_id: streamId,
      kind,
      text,
    });
  }

  endStream(
    channelId: string,
    streamId: string,
    status: StreamEndStatus,
  ): void {
    if (this._connectionState !== "connected") return;
    this.transport.send({
      type: "stream.end",
      channel_id: channelId,
      stream_id: streamId,
      status,
    });
  }

  // A Card Action is a one-shot decision, so unlike message.send it is never
  // queued offline or replayed after a reconnect: a late replay could record
  // a stale answer, and a second send would double-record it.
  sendCardAction(
    channelId: string,
    messageId: number,
    action: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    if (this._connectionState !== "connected")
      return Promise.reject(new NotConnectedError());
    const ref = this.deps.uuid();
    const promise = this.acks.trackCard(ref);
    this.acks.armCard(ref);
    this.transport.send({
      type: "card.action",
      ref,
      channel_id: channelId,
      message_id: messageId,
      action,
      data,
    });
    return promise;
  }

  async requestUpload(
    channelId: string,
    params: UploadUrlParams,
  ): Promise<UploadUrlResponse> {
    return this.http.requestUpload(channelId, params);
  }

  async sendFileMessage(
    channelId: string,
    params: SendFileMessageParams,
  ): Promise<Message> {
    const clientMsgId = params.clientMsgId ?? this.deps.uuid();
    return this.http.sendFileMessage(channelId, clientMsgId, params);
  }

  /**
   * The session is refused for good. Once: until someone signs in again,
   * whatever else is refused (another request, the socket) ends nothing more,
   * and no request reaches the gateway.
   */
  private terminalAuthFailure(error: AuthError): void {
    if (this.refused) return;
    this.endSession("unauthorized", error);
    const stateChanged = this._connectionState !== "unauthorized";
    this.refused = true;
    this.identity = undefined;
    this._connectionState = "unauthorized";
    ++this._identityEpoch;
    this.events.publish("identity.reset", "unauthorized");
    if (stateChanged) this.events.publish("connection.state", "unauthorized");
    this.events.publish("auth.error", error);
  }
}
