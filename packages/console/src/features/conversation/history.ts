import { type Message, normalizeMessage } from "@kithwire/chat-core";
import type { MessageBody, MessagePage } from "@/api/types";

/** A Message as the Console shows it: the SDK's domain Message plus what an Operator also sees. */
export interface DisplayMessage {
  key: string;
  wire: MessageBody;
  /** The SDK Message, or null when the row does not normalize (unknown type, bad id). */
  message: Message | null;
  /** `metadata.visible_to`: Operators see every Message, and are told who else does. */
  visibleTo: string[] | null;
}

const idOf = (message: MessageBody) => Number(message.id);

function visibleToOf(
  metadata: Record<string, unknown> | null,
): string[] | null {
  const value = metadata?.["visible_to"];
  return Array.isArray(value) &&
    value.every((entry) => typeof entry === "string")
    ? value
    : null;
}

export function toDisplayMessage(wire: MessageBody): DisplayMessage {
  const { visible_to: _hidden, ...metadata } = wire.metadata ?? {};
  let message: Message | null;
  try {
    // Attachments are opened through the attachment URL endpoint, never
    // through the SDK's signed-URL tiles.
    message = normalizeMessage({
      ...wire,
      content: wire.content ?? "",
      metadata,
      attachments: undefined,
    });
  } catch {
    message = null;
  }
  return {
    key: String(wire.id),
    wire,
    message,
    visibleTo: visibleToOf(wire.metadata),
  };
}

/** All loaded pages as one ascending, de-duplicated history. */
export function mergePages(pages: readonly MessagePage[]): DisplayMessage[] {
  const byId = new Map<string, MessageBody>();
  for (const page of pages)
    for (const message of page.messages) byId.set(String(message.id), message);
  return [...byId.values()]
    .sort((a, b) => idOf(a) - idOf(b))
    .map(toDisplayMessage);
}

/** The `before` cursor for the next older page, or undefined at the beginning. */
export function olderCursor(page: MessagePage): string | undefined {
  if (!page.has_more || page.messages.length === 0) return undefined;
  return String(Math.min(...page.messages.map(idOf)));
}

/** The pages with one Message marked deleted, as a delete leaves it. */
export function markDeleted(
  pages: readonly MessagePage[],
  id: string,
): MessagePage[] {
  return pages.map((page) => ({
    ...page,
    messages: page.messages.map((message) =>
      String(message.id) === id
        ? { ...message, is_deleted: true, content: "" }
        : message,
    ),
  }));
}
