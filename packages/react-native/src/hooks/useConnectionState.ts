import type { ConnectionState } from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/ChatProvider";

/** The provider's connection state. */
export function useConnectionState(): ConnectionState {
  return useKithwireChatContext().connectionState;
}
