import { useState } from "react";
import { CardActionError, type CardActionHandler } from "@kithwire/chat-core";
import { useLocalization } from "../../localization/provider";
import type { ChatStringSet } from "../../localization/types";

/** The localised reason a Card Action failed. */
export function cardActionErrorText(
  error: unknown,
  strings: ChatStringSet,
): string {
  if (!(error instanceof CardActionError)) return strings.CARD_ACTION_FAILED;
  return error.reason === "not_sent"
    ? strings.CARD_ACTION_NOT_SENT
    : strings.CONNECTION_DISCONNECTED;
}

/** Sends one Card Action at a time and keeps the last failure's text. */
export function useCardActionSubmit(onAction: CardActionHandler) {
  const strings = useLocalization();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(actionId: string) {
    setPendingId(actionId);
    setError(null);
    try {
      await onAction(actionId);
    } catch (cause) {
      setError(cardActionErrorText(cause, strings));
    } finally {
      setPendingId(null);
    }
  }

  return { pendingId, error, submit };
}
