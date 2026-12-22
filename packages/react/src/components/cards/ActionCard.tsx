"use client";

import { useUserNames } from "../../hooks/useUserNames";
import { useLocalization } from "../../localization/provider";
import { parseActionOptions } from "@kithwire/chat-core";
import type { CardRenderProps } from "./types";
import { useCardActionSubmit } from "./use-card-action-submit";

/**
 * Sample action card. `onAction` is supplied by the SDK: it records the
 * answer through the gateway and resolves on ack. Every participant then
 * receives the updated card through `metadata._actions`, surfaced here as
 * `actions`, so both clients flip to "answered" together.
 */
export function ActionCard({
  metadata,
  content,
  actions,
  currentUserId,
  onAction,
}: CardRenderProps) {
  const strings = useLocalization();
  const nameOf = useUserNames();
  const { pendingId, error, submit } = useCardActionSubmit(onAction);

  const title = typeof metadata.title === "string" ? metadata.title : undefined;
  const body = typeof metadata.body === "string" ? metadata.body : content;
  const options = parseActionOptions(metadata);

  const latest = actions[actions.length - 1];
  const answered = latest !== undefined;
  const labelFor = (id: string) =>
    options.find((o) => o.id === id)?.label ?? id;
  // A name or a stand-in, never the user id.
  const nameFor = (userId: string) =>
    userId === currentUserId
      ? strings.YOU
      : (nameOf(userId) ?? strings.UNKNOWN_USER);

  const disabled = answered || pendingId !== null;
  // A failed local attempt is moot once any participant's answer lands, so
  // the error is derived from the unanswered state rather than cleared by hand.
  const visibleError = answered ? null : error;

  return (
    <div data-testid="actioncard" className={"kithwire-cards-action-card-1"}>
      {title && <div className={"kithwire-cards-action-card-2"}>{title}</div>}
      {body && <div className={"kithwire-cards-action-card-3"}>{body}</div>}
      {!answered && options.length > 0 && (
        <div className={"kithwire-cards-action-card-4"}>
          {options.map((action, index) => (
            <button
              type="button"
              key={action.id}
              onClick={() => submit(action.id)}
              disabled={disabled}
              aria-busy={pendingId === action.id || undefined}
              className={"kithwire-cards-action-card-5"}
              // Documented convention: the first metadata.actions entry is
              // the primary action.
              data-primary={index === 0}
            >
              {pendingId === action.id ? strings.SENDING : action.label}
            </button>
          ))}
        </div>
      )}
      {latest && (
        <div role="status" className={"kithwire-cards-action-card-6"}>
          {strings.ANSWERED(nameFor(latest.userId), labelFor(latest.action))}
        </div>
      )}
      {visibleError && (
        <div role="alert" className={"kithwire-cards-action-card-7"}>
          {visibleError} {strings.ACTION_RETRY}
        </div>
      )}
    </div>
  );
}
