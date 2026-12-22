import { useEffect, useMemo } from "react";
import {
  createReadMarker,
  followReadMarker,
  type Message,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";
import { useChannelScope } from "./use-channel-scope";

/** A page nobody is looking at reads nothing; without a document, nothing hides it. */
const pageIsVisible = () =>
  typeof document === "undefined" || document.visibilityState === "visible";

/**
 * Marks `channelId` read from the rows on screen (`createReadMarker` in
 * @kithwire/chat-core): returns the callback the timeline reports its viewable
 * messages to, or `undefined` when `enabled` is false. Only a row the user
 * can see, of a page that is visible, marks anything; a hidden page that
 * comes back marks what is on screen then, unless `enabled` turned false
 * meanwhile. Each id is sent once per channel and signed-in identity, and
 * again only if the gateway did not commit it and the connection recovered
 * or the channel's capabilities changed (`followReadMarker`).
 */
export function useReadOnView(
  channelId: string,
  enabled: boolean,
): ((messages: readonly Message[]) => void) | undefined {
  const { client, currentUserId } = useKithwireChatContext();
  const scope = useChannelScope(channelId);
  const marker = useMemo(
    () =>
      createReadMarker(
        currentUserId,
        (id) => client.markAsRead(channelId, id),
        pageIsVisible(),
      ),
    [client, channelId, currentUserId, scope],
  );
  // Turned off, rows recorded so far are forgotten: nothing is sent later.
  useEffect(() => marker.enabled(enabled), [marker, enabled]);
  useEffect(
    () => followReadMarker(client, channelId, currentUserId, marker),
    [client, channelId, currentUserId, marker],
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const follow = () => marker.attending(pageIsVisible());
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => document.removeEventListener("visibilitychange", follow);
  }, [marker]);
  return enabled ? marker.viewing : undefined;
}
