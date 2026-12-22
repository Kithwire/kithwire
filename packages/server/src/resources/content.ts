import type { AdminHttp, RequestOptions } from "../http";
import { walkPages } from "../pagination";
import type {
  AttachmentUrl,
  AuditEvent,
  ListAuditEventsParams,
  ListMessagesParams,
  Message,
  MessagePage,
  Page,
  WalkParams,
} from "../types";
import * as wire from "../wire";

/** The Messages of one Channel. Reading them is a Content read, recorded in the audit log. */
export interface MessagesResource {
  /**
   * One page of the Channel's history, in the direction it is read: back in
   * time from the newest Message or from `before`, newest first; forward from
   * `after`, oldest first. Either way the last item's id continues the read,
   * as the same `before` or `after`. Grant: `messages.read`.
   */
  list(
    channelId: string,
    params?: ListMessagesParams,
    options?: RequestOptions,
  ): Promise<MessagePage>;
  /**
   * Every Message of the Channel in the order `list` answers, page by page:
   * newest first back from the newest Message or from `before`, oldest first
   * forward from `after`. Each page is a Content read. Grant: `messages.read`.
   */
  listAll(
    channelId: string,
    params?: ListMessagesParams,
    options?: RequestOptions,
  ): AsyncGenerator<Message>;
  /** Deletes any Message; the Channel is told as for a User's own deletion. Grant: `messages.delete`. */
  delete(
    channelId: string,
    messageId: number,
    options?: RequestOptions,
  ): Promise<void>;
  /** A short-lived download URL for an attachment; a Content read. Grant: `messages.read`. */
  attachmentUrl(
    channelId: string,
    attachmentId: number,
    options?: RequestOptions,
  ): Promise<AttachmentUrl>;
}

export interface AuditEventsResource {
  /** One page of the Application's audit log, newest first. Grant: `audit.read`. */
  list(
    params?: ListAuditEventsParams,
    options?: RequestOptions,
  ): Promise<Page<AuditEvent>>;
  /** Every matching audit event, newest first. Grant: `audit.read`. */
  listAll(
    params?: WalkParams<ListAuditEventsParams>,
    options?: RequestOptions,
  ): AsyncGenerator<AuditEvent>;
}

export const createMessagesResource = (http: AdminHttp): MessagesResource => {
  const list: MessagesResource["list"] = (channelId, params = {}, options) =>
    http.call(
      "content.listMessages",
      () => ({
        params: { channelId },
        query: wire.encode.messagesQuery(params),
      }),
      wire.messagePage(params.after === undefined ? "back" : "forward"),
      options,
    );
  // Each page starts where the one before it ended: at its last item.
  async function* listAll(
    channelId: string,
    params: ListMessagesParams = {},
    options?: RequestOptions,
  ) {
    // Refuses both directions at once before the first page is asked for.
    wire.encode.messagesQuery(params);
    const forward = params.after !== undefined;
    let from = forward ? params.after : params.before;
    for (;;) {
      const { limit } = params;
      const page = await list(
        channelId,
        forward ? { after: from, limit } : { before: from, limit },
        options,
      );
      yield* page.items;
      from = page.items.at(-1)?.id;
      if (!page.hasMore || from === undefined) return;
    }
  }
  return {
    list,
    listAll,
    delete: (channelId, messageId, options) =>
      http.call(
        "content.deleteMessage",
        () => ({ params: { channelId, messageId: String(messageId) } }),
        wire.none,
        options,
      ),
    attachmentUrl: (channelId, attachmentId, options) =>
      http.call(
        "content.attachmentUrl",
        () => ({ params: { channelId, attachmentId: String(attachmentId) } }),
        wire.attachmentUrl,
        options,
      ),
  };
};

export const createAuditEventsResource = (
  http: AdminHttp,
): AuditEventsResource => {
  const list: AuditEventsResource["list"] = (params = {}, options) =>
    http.call(
      "content.listAuditEvents",
      () => ({ params: {}, query: wire.encode.auditEventsQuery(params) }),
      wire.auditEventPage,
      options,
    );
  return {
    list,
    listAll: (params = {}, options) =>
      walkPages((cursor) => list({ ...params, cursor }, options)),
  };
};
