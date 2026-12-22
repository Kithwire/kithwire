import type { SendMessageParams } from "@kithwire/chat-core";

/**
 * What the samples send for a composer line: `/link`, `/action` and
 * `/action-for` post demo cards, anything else is text.
 *
 * `/action-for` adds `visible_to: [sender]`. That is a rendering hint, not
 * access control: the gateway delivers the message to every member of the
 * channel and the SDK renderers merely skip it for users outside the list.
 * Confidential content needs a channel with the right membership.
 */
export function composedMessage(
  text: string,
  currentUserId: string,
): SendMessageParams {
  if (text === "/link")
    return {
      type: "custom",
      customType: "link_preview",
      content: "Check out this link",
      metadata: {
        url: "https://example.com",
        title: "Example Domain",
        description: "A domain reserved for documentation examples.",
      },
    };
  if (text === "/action" || text === "/action-for")
    return {
      type: "custom",
      customType: "action_card",
      content: "New refund request",
      metadata: {
        title: "Refund request",
        body: "Order 1042 arrived damaged. The customer asks for a refund of $24.00.",
        actions: [
          { id: "accept", label: "Accept" },
          { id: "decline", label: "Decline" },
        ],
        // Rendering hint only: every member still receives this message.
        ...(text === "/action-for" ? { visible_to: [currentUserId] } : {}),
      },
    };
  return { content: text };
}

/** "Bob is typing…" / "Bob, Eve are typing…", or "" when nobody else types. */
export function typingLabel(
  typingUserIds: readonly string[],
  currentUserId: string,
  displayName: (userId: string) => string,
): string {
  const names = typingUserIds
    .filter((id) => id !== currentUserId)
    .map(displayName);
  if (names.length === 0) return "";
  return names.length === 1
    ? `${names[0]} is typing…`
    : `${names.join(", ")} are typing…`;
}
