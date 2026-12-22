import type { ClientAction } from "../protocol/client-actions";
import type { PresenceStatus } from "../protocol/frames";
import type { PubSub } from "../pubsub/index";
import type { ConnectionState } from "../transport/types";
import type { CardActionEvent } from "../types/card";
import type { Channel, Participant } from "../types/channel";
import type { Unsubscribe } from "../types/common";
import type { Message, MessageUpdate, MessagesRefresh } from "../types/message";
import type { StreamEnd, StreamIdentity, StreamUpdate } from "../types/stream";
import type { AuthError } from "./auth-error";
import type { ChatEvents, IdentityReset } from "./chat-events";
import type { FrameDecodeError } from "../protocol/decode-server-frame";
import type { ProtocolError, StoredSendsDiscardedError } from "./errors";

/** The subscription half of the ChatClient contract, over one event bus. */
export class ChatEventSource {
  constructor(protected readonly events: PubSub<ChatEvents>) {}

  onProtocolError(
    handler: (
      error: ProtocolError | FrameDecodeError | StoredSendsDiscardedError,
    ) => void,
  ): Unsubscribe {
    return this.events.subscribe("protocol.error", handler);
  }

  onConnectionStateChange(
    handler: (state: ConnectionState) => void,
  ): Unsubscribe {
    return this.events.subscribe("connection.state", handler);
  }

  onMessage(handler: (message: Message) => void): Unsubscribe {
    return this.events.subscribe("message", handler);
  }

  onMessageUpdated(handler: (update: MessageUpdate) => void): Unsubscribe {
    return this.events.subscribe("message.updated", handler);
  }

  onMessageDeleted(
    handler: (channelId: string, messageId: number) => void,
  ): Unsubscribe {
    return this.events.subscribe("message.deleted", (e) =>
      handler(e.channelId, e.messageId),
    );
  }

  onTypingUpdate(
    handler: (channelId: string, userId: string, isTyping: boolean) => void,
  ): Unsubscribe {
    return this.events.subscribe("typing.update", (e) =>
      handler(e.channelId, e.userId, e.isTyping),
    );
  }

  onStreamUpdated(handler: (update: StreamUpdate) => void): Unsubscribe {
    return this.events.subscribe("stream.updated", handler);
  }

  onStreamEnded(handler: (end: StreamEnd) => void): Unsubscribe {
    return this.events.subscribe("stream.ended", handler);
  }

  onCardActioned(handler: (event: CardActionEvent) => void): Unsubscribe {
    return this.events.subscribe("card.actioned", handler);
  }

  onPresenceUpdate(
    handler: (userId: string, status: PresenceStatus) => void,
  ): Unsubscribe {
    return this.events.subscribe("presence.update", (e) =>
      handler(e.userId, e.status),
    );
  }

  onReadUpdate(
    handler: (channelId: string, userId: string, lastReadMsgId: number) => void,
  ): Unsubscribe {
    return this.events.subscribe("read.update", (e) =>
      handler(e.channelId, e.userId, e.lastReadMsgId),
    );
  }

  onParticipantJoined(
    handler: (channelId: string, participant: Participant) => void,
  ): Unsubscribe {
    return this.events.subscribe("participant.joined", (e) =>
      handler(e.channelId, e.participant),
    );
  }

  onParticipantLeft(
    handler: (channelId: string, userId: string) => void,
  ): Unsubscribe {
    return this.events.subscribe("participant.left", (e) =>
      handler(e.channelId, e.userId),
    );
  }

  onParticipantUpdated(
    handler: (
      channelId: string,
      userId: string,
      role: string,
      participant: Participant,
    ) => void,
  ): Unsubscribe {
    return this.events.subscribe("participant.updated", (event) =>
      handler(event.channelId, event.userId, event.role, event.participant),
    );
  }

  onChannelLoaded(handler: (channel: Channel) => void): Unsubscribe {
    return this.events.subscribe("channel.loaded", (e) => handler(e.channel));
  }

  onConnectionClosing(handler: (reason: string) => void): Unsubscribe {
    return this.events.subscribe("connection.closing", (e) =>
      handler(e.reason),
    );
  }

  onMessagesRefreshed(
    handler: (refresh: MessagesRefresh) => void,
  ): Unsubscribe {
    return this.events.subscribe("messages.refreshed", handler);
  }

  onStreamExpired(handler: (stream: StreamIdentity) => void): Unsubscribe {
    return this.events.subscribe("stream.expired", handler);
  }

  onAuthError(handler: (error: AuthError) => void): Unsubscribe {
    return this.events.subscribe("auth.error", handler);
  }

  onIdentityReset(handler: (reason: IdentityReset) => void): Unsubscribe {
    return this.events.subscribe("identity.reset", handler);
  }

  onChannelCapabilities(
    handler: (channelId: string, capabilities: ClientAction[]) => void,
  ): Unsubscribe {
    return this.events.subscribe("channel.capabilities", (event) =>
      handler(event.channelId, event.capabilities),
    );
  }
}
