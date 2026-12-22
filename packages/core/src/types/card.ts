/**
 * A participant's recorded response to a Custom Card, read from the card
 * message's reserved `metadata._actions` via `getCardActions`. camelCase
 * counterpart of the wire `CardActionRecordWire`.
 */
export interface CardActionRecord {
  userId: string;
  action: string;
  data: Record<string, unknown>;
  /** ISO timestamp assigned by the gateway. */
  at: string;
}

/** Real-time fan-out of a Card Action, delivered to `onCardActioned`. */
export interface CardActionEvent {
  channelId: string;
  messageId: number;
  action: string;
  data: Record<string, unknown>;
  userId: string;
  at: string;
}
