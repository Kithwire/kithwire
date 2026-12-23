import { AuthError } from "./auth-error";
import { RequestCancelledError, RequestSupersededError } from "./errors";
import type { PushDevice } from "../push/push-payload";
import type { TokenSource } from "./session-tokens";
import {
  normalizeChannel,
  normalizeChannelFull,
  normalizeChannelListPage,
  normalizeMessage,
  normalizeUnreadSummary,
  normalizeUploadUrlResponse,
  normalizeMessageId,
} from "./normalize";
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
  GetMessagesParams,
  UpdateMessageParams,
  SendFileMessageParams,
  UploadUrlParams,
  UploadUrlResponse,
} from "../types/message";

const channelPath = (channelId: string) =>
  `/channels/${encodeURIComponent(channelId)}`;

/** The gateway answered a REST request with a status the client has no class for. */
export class HttpResponseError extends Error {
  constructor(
    readonly status: number,
    body: string,
  ) {
    super(`HTTP ${status}: ${body}`);
    this.name = "HttpResponseError";
  }
}

const responseError = (status: number, body: string): Error =>
  normalizeChannelFull(status, body) ?? new HttpResponseError(status, body);

export interface HttpClientOptions {
  /** Called once a refreshed credential is still refused. */
  onUnauthorized?: (error: AuthError) => void;
  /**
   * An authentication failure of a request started under an older generation
   * is superseded: it must not end a session that began since.
   */
  requestGeneration?: () => number;
  /**
   * Changes when the signed-in identity does. A request started under an
   * older epoch is not transmitted, and its answer is not delivered.
   */
  identityEpoch?: () => number;
  /**
   * True while the session is refused for good: every request then rejects
   * with `AuthError` at once, and the gateway is not asked again.
   */
  refused?: () => boolean;
  fetch?: typeof fetch;
}

/** What a request must still match when it resumes after waiting. */
interface RequestOrigin {
  signal: AbortSignal | null | undefined;
  generation: number | undefined;
  epoch: number | undefined;
}

export class HttpClient {
  private readonly onUnauthorized?: (error: AuthError) => void;
  private readonly requestGeneration?: () => number;
  private readonly identityEpoch?: () => number;
  private readonly refused?: () => boolean;
  private readonly fetch: typeof fetch;

  constructor(
    readonly baseUrl: string,
    private getToken: TokenSource,
    options: HttpClientOptions = {},
  ) {
    this.onUnauthorized = options.onUnauthorized;
    this.requestGeneration = options.requestGeneration;
    this.identityEpoch = options.identityEpoch;
    this.refused = options.refused;
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  /** Throws unless the caller still wants the request and its identity is signed in. */
  private assertCurrent(origin: RequestOrigin): void {
    if (origin.signal?.aborted) throw new RequestCancelledError();
    if (origin.epoch !== this.identityEpoch?.())
      throw new RequestSupersededError();
  }

  /** Throws unless an authentication failure may still end the session. */
  private assertAuthenticationCurrent(origin: RequestOrigin): void {
    this.assertCurrent(origin);
    if (origin.generation !== this.requestGeneration?.())
      throw new RequestSupersededError();
  }

  /**
   * The outcome of one step of a request. A step that fails once the request
   * is void (cancelled, or its identity ended) fails for that reason: the
   * network error of another user's request tells the caller nothing.
   */
  private async current<T>(
    origin: RequestOrigin,
    step: () => Promise<T> | T,
  ): Promise<T> {
    try {
      return await step();
    } catch (error) {
      this.assertCurrent(origin);
      throw error;
    }
  }

  /** The token to send, replacing `rejected` when the gateway refused it. */
  private async token(
    origin: RequestOrigin,
    rejected: string | undefined,
  ): Promise<string> {
    try {
      return await this.getToken(rejected);
    } catch (error) {
      this.assertCurrent(origin);
      if (!(error instanceof AuthError)) throw error;
      this.assertAuthenticationCurrent(origin);
      // The provider's own denial is terminal (docs/protocol.md); only a
      // gateway 401 earns a refresh.
      this.onUnauthorized?.(error);
      throw error;
    }
  }

  private async req<T>(
    url: string,
    init?: RequestInit,
    rejected: string | undefined = undefined,
    origin: RequestOrigin = {
      signal: init?.signal,
      generation: this.requestGeneration?.(),
      epoch: this.identityEpoch?.(),
    },
  ): Promise<T> {
    this.assertCurrent(origin);
    if (this.refused?.()) throw new AuthError();
    const token = await this.token(origin, rejected);
    // The token may by now be another user's: nothing is sent for the old one.
    this.assertCurrent(origin);
    const res = await this.current(origin, () =>
      this.fetch(`${this.baseUrl}${url}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...init?.headers,
        },
      }),
    );
    this.assertCurrent(origin);
    if (res.status === 401) {
      await this.current(origin, () => res.body?.cancel());
      this.assertAuthenticationCurrent(origin);
      // One refresh: the provider is asked for a token to replace this one.
      if (rejected === undefined) return this.req<T>(url, init, token, origin);
      // Another request has replaced this token since: its refusal is stale,
      // and only this request, not the session, is over.
      if (this.getToken.isHeld && !this.getToken.isHeld(token))
        throw new RequestSupersededError();
      const error = new AuthError();
      this.onUnauthorized?.(error);
      throw error;
    }
    if (!res.ok) {
      const body = await this.current(origin, () => res.text());
      this.assertCurrent(origin);
      throw responseError(res.status, body);
    }
    const result =
      res.status === 204
        ? undefined
        : await this.current(origin, () => res.json());
    this.assertCurrent(origin);
    return result as T;
  }

  async listChannels(
    params: ListChannelsParams = {},
    signal?: AbortSignal,
  ): Promise<ChannelListPage> {
    const qs = new URLSearchParams();
    if (params.cursor) qs.set("cursor", params.cursor);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.status) qs.set("status", params.status);
    if (params.type) qs.set("type", params.type);
    const query = qs.toString();
    const suffix = query ? `?${query}` : "";
    const raw = await this.req<Record<string, unknown>>(`/channels${suffix}`, {
      signal,
    });
    return normalizeChannelListPage(raw);
  }

  async getUnreadSummary(
    params: UnreadSummaryParams = {},
    signal?: AbortSignal,
  ): Promise<UnreadSummary> {
    const qs = new URLSearchParams();
    if (params.status) qs.set("status", params.status);
    if (params.type) qs.set("type", params.type);
    const query = qs.toString();
    const suffix = query ? `?${query}` : "";
    const raw = await this.req<Record<string, unknown>>(
      `/channels/unread${suffix}`,
      { signal },
    );
    return normalizeUnreadSummary(raw);
  }

  async registerPushDevice({ token, platform }: PushDevice): Promise<void> {
    await this.req("/push/devices", {
      method: "POST",
      body: JSON.stringify({ token, platform }),
    });
  }

  async unregisterPushDevice(token: string): Promise<void> {
    await this.req("/push/devices/unregister", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  }

  async getChannel(channelId: string): Promise<Channel> {
    const raw = await this.req<Record<string, unknown>>(
      `${channelPath(channelId)}`,
    );
    return normalizeChannel(raw);
  }

  async createChannel(params: CreateChannelParams): Promise<Channel> {
    const raw = await this.req<Record<string, unknown>>("/channels", {
      method: "POST",
      body: JSON.stringify({
        type: params.type,
        participants: params.participants.map((p) => ({
          user_id: p.userId,
          role: p.role,
          metadata: p.metadata,
        })),
        metadata: params.metadata,
      }),
    });
    return normalizeChannel(raw);
  }

  async updateChannel(
    channelId: string,
    params: UpdateChannelParams,
  ): Promise<Channel> {
    const raw = await this.req<Record<string, unknown>>(
      `${channelPath(channelId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(params),
      },
    );
    return normalizeChannel(raw);
  }

  async addParticipant(
    channelId: string,
    params: AddParticipantParams,
  ): Promise<void> {
    await this.req<void>(`${channelPath(channelId)}/participants`, {
      method: "POST",
      body: JSON.stringify({
        user_id: params.userId,
        role: params.role,
        metadata: params.metadata,
      }),
    });
  }

  async removeParticipant(channelId: string, userId: string): Promise<void> {
    await this.req<void>(
      `${channelPath(channelId)}/participants/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
    );
  }

  async getMessages(
    channelId: string,
    params: GetMessagesParams,
    signal?: AbortSignal,
  ): Promise<{ messages: Message[]; hasMore: boolean }> {
    const qs = new URLSearchParams();
    if (params.before) qs.set("before", String(params.before));
    if (params.after) qs.set("after", String(params.after));
    if (params.limit) qs.set("limit", String(params.limit));
    const query = qs.toString();
    const suffix = query ? `?${query}` : "";
    const data = await this.req<{
      messages: Record<string, unknown>[];
      has_more: boolean;
    }>(`${channelPath(channelId)}/messages${suffix}`, { signal });
    return {
      messages: data.messages.map(normalizeMessage),
      hasMore: data.has_more,
    };
  }

  async sendFileMessage(
    channelId: string,
    clientMsgId: string,
    params: SendFileMessageParams,
  ): Promise<Message> {
    const raw = await this.req<Record<string, unknown>>(
      `${channelPath(channelId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify({
          type: "file",
          content: params.content,
          metadata: params.metadata,
          client_msg_id: clientMsgId,
          attachments: params.attachments.map((file) => ({
            storage_key: file.storageKey,
            file_name: file.fileName,
            mime_type: file.mimeType,
            file_size: file.fileSize,
          })),
        }),
      },
    );
    return normalizeMessage(raw);
  }

  async updateMessage(
    channelId: string,
    messageId: number,
    params: UpdateMessageParams,
  ): Promise<Message> {
    const raw = await this.req<Record<string, unknown>>(
      `${channelPath(channelId)}/messages/${messageId}`,
      {
        method: "PATCH",
        body: JSON.stringify(params),
      },
    );
    return normalizeMessage(raw);
  }

  async deleteMessage(channelId: string, messageId: number): Promise<void> {
    await this.req<void>(`${channelPath(channelId)}/messages/${messageId}`, {
      method: "DELETE",
    });
  }

  async searchMessages(channelId: string, query: string): Promise<Message[]> {
    const data = await this.req<{ messages: Record<string, unknown>[] }>(
      `${channelPath(channelId)}/messages/search?q=${encodeURIComponent(query)}`,
    );
    return data.messages.map(normalizeMessage);
  }

  async getReadReceipts(
    channelId: string,
  ): Promise<Array<{ userId: string; lastReadMsgId: number }>> {
    const data = await this.req<{
      receipts: Array<{ user_id: string; last_read_msg_id: number }>;
    }>(`${channelPath(channelId)}/read`);
    return data.receipts.map((r) => ({
      userId: r.user_id,
      lastReadMsgId: normalizeMessageId(r.last_read_msg_id),
    }));
  }

  async requestUpload(
    channelId: string,
    params: UploadUrlParams,
  ): Promise<UploadUrlResponse> {
    const raw = await this.req<Record<string, unknown>>(
      `${channelPath(channelId)}/uploads`,
      {
        method: "POST",
        body: JSON.stringify({
          file_name: params.fileName,
          mime_type: params.mimeType,
          file_size: params.fileSize,
        }),
      },
    );
    return normalizeUploadUrlResponse(raw);
  }
}
