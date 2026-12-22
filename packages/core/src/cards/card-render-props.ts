import type { ChatClient } from "../client/types";
import { getCardActions } from "../client/normalize";
import type { CardActionRecord } from "../types/card";
import type { Message } from "../types/message";

/** Why the SDK refused a Card Action before it reached the gateway. */
export type CardActionRefusal = "not_sent" | "not_connected";

export class CardActionError extends Error {
  constructor(readonly reason: CardActionRefusal) {
    super(
      reason === "not_sent" ? "Card not yet sent" : "Not connected to a chat",
    );
    this.name = "CardActionError";
  }
}

/**
 * Records a Card Action through the gateway (`client.sendCardAction`) and
 * resolves on acknowledgement. Rejects with a `CardActionError` when the card
 * has no server id yet or there is no client, otherwise with the client's
 * timeout or the gateway's error.
 */
export type CardActionHandler = (
  action: string,
  data?: Record<string, unknown>,
) => Promise<void>;

/** Application callback that fires alongside the gateway send. */
export type LegacyCardActionHandler = (
  action: string,
  data: Record<string, unknown>,
) => void;

export interface CardRenderProps {
  message: Message;
  /** The card's server id; 0 while the message is still pending. */
  messageId: number;
  /** The registry key the renderer was found under. */
  customType: string;
  metadata: Record<string, unknown>;
  content: string;
  /** Recorded answers read from the reserved `metadata._actions`. */
  actions: CardActionRecord[];
  /** The authenticated user, so a renderer can find its own answer. */
  currentUserId?: string;
  /**
   * Whether the card's sender is an Agent participant of the channel
   * (`Participant.isAgent`). Message metadata never sets it: any member can
   * write `metadata.agent`, so gate what only an Agent may show on this.
   * False when whoever rendered the card did not say.
   */
  senderIsAgent: boolean;
  onAction: CardActionHandler;
}

/** A card renderer; each SDK fixes `Node` to its element type. */
export type CardRenderer<Node> = (props: CardRenderProps) => Node;

export interface BuildCardRenderPropsInput {
  message: Message;
  /** The registry key the renderer was found under. */
  customType: string;
  /** Omitted outside a provider; `onAction` then rejects with `not_connected`. */
  client?: Pick<ChatClient, "sendCardAction"> | null;
  currentUserId?: string;
  /** The sender's `Participant.isAgent`, from the channel; false when omitted. */
  senderIsAgent?: boolean;
  /** Application callback invoked (synchronously) alongside the gateway send. */
  onAction?: LegacyCardActionHandler;
}

/** The single place that turns a custom Message into `CardRenderProps`. */
export function buildCardRenderProps({
  message,
  customType,
  client,
  currentUserId,
  senderIsAgent = false,
  onAction: legacyOnAction,
}: BuildCardRenderPropsInput): CardRenderProps {
  const onAction: CardActionHandler = (action, data) => {
    if (message.id === 0)
      return Promise.reject(new CardActionError("not_sent"));
    if (!client) return Promise.reject(new CardActionError("not_connected"));
    const payload = data ?? {};
    const sent = client.sendCardAction(
      message.channelId,
      message.id,
      action,
      payload,
    );
    legacyOnAction?.(action, payload);
    return sent;
  };
  return {
    message,
    messageId: message.id,
    customType,
    metadata: message.metadata,
    content: message.content,
    actions: getCardActions(message),
    currentUserId,
    senderIsAgent,
    onAction,
  };
}
