"use client";
import { useState } from "react";
import type { CardRenderProps } from "@kithwire/chat-react";

/** A product-owned card: metadata is untrusted, actions are acknowledged by the gateway. */
export function ReviewSummaryCard({
  content,
  metadata,
  actions,
  onAction,
}: CardRenderProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title =
    typeof metadata.title === "string" ? metadata.title : "Review summary";
  const acknowledged = actions.some(
    (action) => action.action === "acknowledge",
  );
  return (
    <article className="review-summary-card">
      <strong>{title}</strong>
      <p>{content}</p>
      <button
        type="button"
        disabled={pending || acknowledged}
        onClick={async () => {
          setPending(true);
          setError(null);
          try {
            await onAction("acknowledge");
          } catch (error) {
            setError(
              error instanceof Error ? error.message : "Please try again.",
            );
          } finally {
            setPending(false);
          }
        }}
      >
        {acknowledged ? "Acknowledged" : pending ? "Saving…" : "Acknowledge"}
      </button>
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
