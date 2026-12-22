import type { NotificationRoute } from "../db/listener-feeds";

// Only routing is inspected here; local messages still undergo full Schema validation.
export const notificationChannel = (payload: unknown): string | undefined => {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("channel_id" in payload)
  )
    return undefined;
  return typeof payload.channel_id === "string"
    ? payload.channel_id
    : undefined;
};

// Parse once, before spending a backlog slot; pass that value to validation.
export const routeLocalMessage =
  (hasChannel: (id: string) => boolean): NotificationRoute =>
  (notification) => {
    let decoded: unknown;
    try {
      decoded = JSON.parse(notification.payload);
    } catch {
      /* Schema validation reports malformed JSON. */
    }
    const channelId = notificationChannel(decoded);
    if (channelId !== undefined && !hasChannel(channelId)) return undefined;
    return {
      ...notification,
      decoded,
      ...(channelId === undefined ? {} : { channelId }),
    };
  };
