import type {
  CardActionEvent,
  ChatClient,
  Message,
  SendMessageParams,
} from "@kithwire/chat-core";
import type { EveDispatcher } from "../types";

export const AGENT_ID = "agent-eve";
export const CHANNEL_ID = "aaaaaaaa-0000-4000-8000-000000000001";

export type Call = [method: string, ...args: unknown[]];

export function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: CHANNEL_ID,
    senderId: "alice",
    type: "text",
    content: "hello",
    metadata: {},
    clientMsgId: "c-1",
    isDeleted: false,
    createdAt: "2026-09-17T00:00:00.000Z",
    updatedAt: "2026-09-17T00:00:00.000Z",
    sendingStatus: "sent",
    ...overrides,
  };
}

/** Hand-rolled ChatClient stub: records outbound calls, lets tests emit events. */
export function makeClient() {
  const calls: Call[] = [];
  const messageHandlers = new Set<(m: Message) => void>();
  const actionHandlers = new Set<(e: CardActionEvent) => void>();
  let nextId = 100;
  // What the Agent can read over REST, and the Channels it is refused in.
  const stored: Message[] = [];
  const refused = new Set<string>();
  let readFailures = 0;
  // A read in progress for as long as the test holds it.
  let held: Promise<void> | null = null;

  const record =
    (method: string) =>
    (...args: unknown[]) => {
      calls.push([method, ...args]);
    };

  let connectFailures = 0;
  const stub = {
    connect: async (userId: string) => {
      calls.push(["connect", userId]);
      if (connectFailures > 0) {
        connectFailures--;
        throw new Error("token provider unavailable");
      }
    },
    disconnect: async () => {
      calls.push(["disconnect"]);
    },
    startTyping: record("startTyping"),
    stopTyping: record("stopTyping"),
    streamMessage: record("streamMessage"),
    endStream: record("endStream"),
    sendMessage(channelId: string, params: SendMessageParams) {
      calls.push(["sendMessage", channelId, params]);
      const message = makeMsg({
        id: nextId++,
        channelId,
        senderId: AGENT_ID,
        type: params.type ?? "text",
        content: params.content,
        metadata: params.metadata ?? {},
        customType: params.customType,
        clientMsgId: params.clientMsgId ?? `auto-${nextId}`,
      });
      return { localMessage: message, promise: Promise.resolve(message) };
    },
    async getMessages(
      channelId: string,
      params: { after?: number; limit?: number },
    ) {
      calls.push(["getMessages", channelId, params]);
      if (held !== null) {
        const waiting = held;
        held = null;
        await waiting;
      }
      if (readFailures > 0) {
        readFailures--;
        throw new Error("gateway unavailable");
      }
      if (refused.has(channelId))
        throw Object.assign(new Error("HTTP 403"), { status: 403 });
      const messages = stored
        .filter((m) => m.channelId === channelId && m.id > (params.after ?? 0))
        .sort((a, b) => a.id - b.id)
        .slice(0, params.limit ?? 50);
      return { messages, hasMore: false };
    },
    onMessage(handler: (m: Message) => void) {
      messageHandlers.add(handler);
      return () => messageHandlers.delete(handler);
    },
    onCardActioned(handler: (e: CardActionEvent) => void) {
      actionHandlers.add(handler);
      return () => actionHandlers.delete(handler);
    },
  };

  return {
    client: stub as unknown as ChatClient,
    calls,
    /** Make the next `n` connect attempts reject, e.g. a token outage. */
    failNextConnects: (n: number) => {
      connectFailures = n;
    },
    of: (method: string) => calls.filter(([name]) => name === method),
    /** Make `message` readable by the Agent over REST. */
    store: (message: Message) => void stored.push(message),
    /** The Agent is not a member of `channelId`: reading it answers 403. */
    refuse: (channelId: string) => void refused.add(channelId),
    /** Make the next `n` REST reads fail as an outage would. */
    failNextReads: (n: number) => {
      readFailures = n;
    },
    /**
     * Keeps the next REST read in progress until the returned function is
     * called: `fail` ends it as an outage would, `pass` lets it answer.
     */
    holdNextRead: () => {
      let settle: (outcome: "fail" | "pass") => void = () => {};
      held = new Promise<void>((resolve, reject) => {
        settle = (outcome) =>
          outcome === "pass"
            ? resolve()
            : reject(new Error("gateway unavailable"));
      });
      return settle;
    },
    emitMessage: (m: Message) => messageHandlers.forEach((h) => h(m)),
    emitCardActioned: (e: CardActionEvent) =>
      actionHandlers.forEach((h) => h(e)),
  };
}

/** Fake Eve session: records what the adapter dispatches. */
export function makeEve() {
  const calls: Call[] = [];
  const dispatcher: EveDispatcher = {
    async send(...args) {
      calls.push(["send", ...args]);
    },
    async respond(...args) {
      calls.push(["respond", ...args]);
    },
  };
  return { dispatcher, calls };
}
