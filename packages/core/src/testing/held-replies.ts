import type {
  GetMessagesParams,
  Message,
  SendMessageParams,
} from "../types/message";
import { deferred, FakeChatClient } from "./fake-chat-client";

type Page = { messages: Message[]; hasMore: boolean };

/** A history request held open until the test settles it. */
export interface PendingPage {
  channelId: string;
  params: GetMessagesParams;
  resolve(page: Page): void;
  reject(error: Error): void;
}

/** A send held open until the test acknowledges or fails it. */
export interface PendingSend {
  params: SendMessageParams;
  local: Message;
  ack(id: number, createdAt: string): void;
  fail(error: Error): void;
}

/** Hold every history request `client` receives; returns them in arrival order. */
export function holdPages(client: FakeChatClient): PendingPage[] {
  const pages: PendingPage[] = [];
  client.answerGetMessages = (channelId, params) => {
    const page = deferred<Page>();
    pages.push({ channelId, params, ...page });
    return page.promise;
  };
  return pages;
}

/** Hold every send `client` receives until the test acknowledges or fails it. */
export function holdSends(client: FakeChatClient): PendingSend[] {
  const sends: PendingSend[] = [];
  client.answerSend = (local, params) => {
    const reply = deferred<Message>();
    sends.push({
      params,
      local,
      ack: (id, createdAt) =>
        reply.resolve({
          ...local,
          id,
          createdAt,
          updatedAt: createdAt,
          sendingStatus: "sent",
        }),
      fail: reply.reject,
    });
    return reply.promise;
  };
  return sends;
}

/** A FakeChatClient whose history requests and sends wait for the test. */
export function createHeldClient(userId = "u1") {
  const client = new FakeChatClient(userId);
  return { client, pages: holdPages(client), sends: holdSends(client) };
}
