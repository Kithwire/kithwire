import type {
  CardActionEvent,
  ChatClient,
  Message,
  Unsubscribe,
} from "@kithwire/chat-core";
import type { EveAuth, EveDispatcher, EveUserContent } from "./types";

interface PendingInput {
  channelId: string;
  requestId: string;
}

/** Kithwire → Eve: forwards human messages, and answers to open Agent Input cards. */
export class KithwireToEve {
  /** Open Agent Input cards by server message id. */
  private readonly pendingInputs = new Map<number, PendingInput>();

  constructor(
    private readonly client: ChatClient,
    private readonly dispatcher: EveDispatcher,
    private readonly agentUserId: string,
    private readonly onError: (context: string, error: unknown) => void,
  ) {}

  start(): Unsubscribe {
    const offMessage = this.client.onMessage((message) => {
      this.handleKithwireMessage(message).catch((error) =>
        this.onError("forwarding a message to Eve", error),
      );
    });
    const offAction = this.client.onCardActioned((event) => {
      this.handleCardActioned(event).catch((error) =>
        this.onError("forwarding a Card Action to Eve", error),
      );
    });
    return () => {
      offMessage();
      offAction();
    };
  }

  /** Route the first Card Action on `messageId` to Eve as the answer to `requestId`. */
  awaitAnswer(messageId: number, input: PendingInput): void {
    this.pendingInputs.set(messageId, input);
  }

  async handleKithwireMessage(message: Message): Promise<void> {
    // The Agent's own messages come back on the same subscription.
    if (message.senderId === this.agentUserId) return;
    const content = toEveContent(message);
    if (content === null) return;
    await this.dispatcher.send(
      message.channelId,
      content,
      authFor(message.senderId, message.channelId),
    );
  }

  async handleCardActioned(event: CardActionEvent): Promise<void> {
    if (event.userId === this.agentUserId) return;
    const pending = this.pendingInputs.get(event.messageId);
    if (!pending) return;
    // First answer wins; the card records later ones but Eve has moved on.
    this.pendingInputs.delete(event.messageId);

    const text = event.data["text"];
    const response =
      typeof text === "string" && text !== ""
        ? { requestId: pending.requestId, text }
        : { requestId: pending.requestId, optionId: event.action };
    try {
      await this.dispatcher.respond(
        pending.channelId,
        [response],
        authFor(event.userId, pending.channelId),
      );
    } catch (error) {
      this.pendingInputs.set(event.messageId, pending);
      throw error;
    }
  }
}

/** What Eve receives for a human message; `null` for messages Eve ignores. */
export function toEveContent(message: Message): EveUserContent | null {
  if (message.isDeleted) return null;
  if (message.type !== "text" && message.type !== "file") return null;
  const files = (message.attachments ?? []).flatMap((attachment) =>
    attachment.url
      ? [
          {
            type: "file" as const,
            // Presigned GET URL; Eve resolves it through the channel's `fetchFile`.
            data: new URL(attachment.url),
            mediaType: attachment.mimeType,
            filename: attachment.fileName,
          },
        ]
      : [],
  );
  if (files.length === 0)
    return message.content === "" ? null : message.content;
  return [
    ...(message.content
      ? [{ type: "text" as const, text: message.content }]
      : []),
    ...files,
  ];
}

/** Who caused an input: the Kithwire User, in the Channel it came from. */
export function authFor(userId: string, channelId: string): EveAuth {
  return {
    authenticator: "kithwire",
    principalType: "user",
    principalId: userId,
    attributes: { channel_id: channelId },
  };
}
