import { useEffect, useMemo } from "react";
import { AppState } from "react-native";
import {
  createReadMarker,
  followReadMarker,
  type Message,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/ChatProvider";
import { useChannelScope } from "./use-channel-scope";

const appIsActive = () => AppState.currentState === "active";

/**
 * Marks `channelId` read from the rows on screen (`createReadMarker` in
 * @kithwire/chat-core): returns the callback the message list reports its
 * viewable messages to, or `undefined` when `enabled` is false. Only rows
 * on screen mark anything, while the app is active and `focused` is true
 * (pass false while another screen covers this one, e.g. React
 * Navigation's `useIsFocused()`); what is on screen is marked when both
 * return, unless `enabled` turned false meanwhile. Each id is sent once
 * per channel and signed-in identity, and again only if the gateway did not
 * commit it and the connection recovered or the channel's capabilities
 * changed (`followReadMarker`).
 */
export function useReadWhileActive(
  channelId: string,
  enabled: boolean,
  focused: boolean,
): ((messages: readonly Message[]) => void) | undefined {
  const { client, currentUserId } = useKithwireChatContext();
  const scope = useChannelScope(channelId);
  const marker = useMemo(
    () =>
      createReadMarker(
        currentUserId,
        (id) => client.markAsRead(channelId, id),
        false,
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
    const follow = () => marker.attending(focused && appIsActive());
    follow();
    const subscription = AppState.addEventListener("change", follow);
    return () => {
      subscription.remove();
      marker.attending(false);
    };
  }, [marker, focused]);
  return enabled ? marker.viewing : undefined;
}
