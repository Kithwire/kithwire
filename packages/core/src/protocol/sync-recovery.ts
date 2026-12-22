// The close a gateway sends a socket that missed a persisted frame it could
// not deliver: the client reconnects and syncs that channel.
export const SYNC_RECOVERY_CLOSE_CODE = 1011;

const PREFIX = "sync:";
const CHANNEL_REASON = new RegExp(
  `^${PREFIX}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`,
);

/** The close reason naming the channel; bounded by the 123-byte limit because ids are UUIDs. */
export const syncRecoveryReason = (channelId: string): string =>
  `${PREFIX}${channelId.toLowerCase()}`;

/** The channel a syncRecoveryReason names; undefined for any other reason. */
export function syncRecoveryChannel(reason: string): string | undefined {
  return CHANNEL_REASON.exec(reason)?.[1];
}
