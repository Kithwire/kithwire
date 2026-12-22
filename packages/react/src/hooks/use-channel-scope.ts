import { useKithwireChatContext } from "../providers/KithwireChatProvider";

/**
 * Names the signed-in identity's view of `channelId`. State kept under it is
 * shown for no other channel and to no other identity: it changes with the
 * channel, with the user, and when the client ends the identity itself.
 */
export function useChannelScope(channelId: string): string {
  return JSON.stringify([useKithwireChatContext().identityKey, channelId]);
}
