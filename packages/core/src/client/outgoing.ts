import type { MessageSendFrame } from "../protocol/frames";
import type {
  Message,
  SendingStatus,
  SendMessageParams,
} from "../types/message";

export interface OutgoingMessage {
  channelId: string;
  senderId: string;
  clientMsgId: string;
  ref: string;
  sentAt: string;
  params: SendMessageParams;
}

/** The optimistic copy the UI shows until the gateway confirms the send. */
export function localMessage(
  { channelId, senderId, clientMsgId, sentAt, params }: OutgoingMessage,
  sendingStatus: SendingStatus,
): Message {
  return {
    id: 0,
    channelId,
    senderId,
    type: params.type ?? "text",
    content: params.content,
    metadata: params.metadata ?? {},
    customType: params.customType,
    clientMsgId,
    parentId: params.parentId,
    isDeleted: false,
    createdAt: sentAt,
    updatedAt: sentAt,
    sendingStatus,
  };
}

export function messageSendFrame({
  channelId,
  clientMsgId,
  ref,
  params,
}: OutgoingMessage): MessageSendFrame {
  return {
    type: "message.send",
    ref,
    channel_id: channelId,
    msg_type: params.type ?? "text",
    content: params.content,
    metadata: params.metadata,
    custom_type: params.customType,
    client_msg_id: clientMsgId,
    parent_id: params.parentId,
  };
}
