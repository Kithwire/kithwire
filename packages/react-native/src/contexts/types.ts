import type {
  AttachmentUrls,
  ChatClient,
  ConnectionState,
} from "@kithwire/chat-core";

export interface ChatContextValue {
  client: ChatClient;
  connectionState: ConnectionState;
  /** Why the last `connect` failed; cleared once the client connects. */
  connectionError: Error | null;
  currentUserId: string;
  /**
   * Names the signed-in identity; changes when the user does and when the
   * client ends the identity itself. State is keyed by it, not by the user.
   */
  identityKey: string;
  /** Re-signs expired attachment URLs; one per provider and identity. */
  attachmentUrls: AttachmentUrls;
}
