import { useKithwireChatContext } from "../providers/ChatProvider";

export function useKithwireChat() {
  const { client, connectionState, connectionError, currentUserId } =
    useKithwireChatContext();
  return {
    client,
    connectionState,
    connectionError,
    currentUser: currentUserId,
  };
}
