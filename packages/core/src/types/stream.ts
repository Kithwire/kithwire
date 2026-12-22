import type {
  StreamKind,
  StreamEndStatus,
  StreamActivityItem,
} from "../protocol/frames";

export type { StreamKind, StreamEndStatus, StreamActivityItem };

/**
 * Snapshot of an in-progress Agent Stream. Streams are ephemeral: they are
 * never persisted and are replaced by the final Message that shares the
 * `streamId` as its `clientMsgId`. `text` is the full current value, not a
 * delta. See
 */
export interface StreamUpdate {
  channelId: string;
  streamId: string;
  kind: StreamKind;
  text: string;
  senderId: string;
}

/** Identifies one sender's Stream in a channel. */
export interface StreamIdentity {
  channelId: string;
  streamId: string;
  senderId: string;
}

/** A Stream terminated without a final Message (cancelled or failed). */
export interface StreamEnd {
  channelId: string;
  streamId: string;
  status: StreamEndStatus;
  senderId: string;
}
