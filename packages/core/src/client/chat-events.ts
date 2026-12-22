import type { ClientAction } from "../protocol/client-actions";
import type { PresenceStatus } from "../protocol/frames";
import type { ConnectionState } from "../transport/types";
import type { CardActionEvent } from "../types/card";
import type { Channel, Participant } from "../types/channel";
import type { Message, MessageUpdate, MessagesRefresh } from "../types/message";
import type { StreamEnd, StreamIdentity, StreamUpdate } from "../types/stream";
import type { AuthError } from "./auth-error";
import type { FrameDecodeError } from "../protocol/decode-server-frame";
import type { ProtocolError, StoredSendsDiscardedError } from "./errors";

/**
 * Why everything loaded for the signed-in identity must be dropped: another
 * identity connected (`switched`: another user, or the same user id in
 * another Application or on another gateway), the session was refused for
 * good (`unauthorized`), or someone connected after such a refusal
 * (`signed_in`). Nothing can be loaded between `unauthorized` and
 * `signed_in`; after `switched` and `signed_in` everything can be loaded
 * again, as the identity that connected.
 */
export type IdentityReset = "switched" | "unauthorized" | "signed_in";

/** Everything ChatClientImpl publishes to its subscribers, by event name. */
export interface ChatEvents {
  "auth.error": AuthError;
  "identity.reset": IdentityReset;
  "protocol.error":
    | ProtocolError
    | FrameDecodeError
    | StoredSendsDiscardedError;
  "connection.state": ConnectionState;
  "channel.capabilities": {
    channelId: string;
    capabilities: ClientAction[];
  };
  message: Message;
  "message.updated": MessageUpdate;
  "message.deleted": { channelId: string; messageId: number };
  "messages.refreshed": MessagesRefresh;
  "typing.update": { channelId: string; userId: string; isTyping: boolean };
  "stream.updated": StreamUpdate;
  "stream.ended": StreamEnd;
  "stream.expired": StreamIdentity;
  "card.actioned": CardActionEvent;
  "presence.update": { userId: string; status: PresenceStatus };
  "read.update": { channelId: string; userId: string; lastReadMsgId: number };
  "participant.joined": { channelId: string; participant: Participant };
  "participant.left": { channelId: string; userId: string };
  "participant.updated": {
    channelId: string;
    userId: string;
    role: string;
    /** The participant as stored now; presence is not part of the event. */
    participant: Participant;
  };
  "connection.closing": { reason: string };
  "channel.loaded": { channel: Channel };
}
