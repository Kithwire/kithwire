import { useIsFocused } from "@react-navigation/native";
import type { Message } from "@kithwire/chat-core";
import { useEffect, useRef, useState } from "react";
import { AppState, type ViewToken } from "react-native";

/**
 * Marks read the newest message from someone else that is at least 60%
 * visible, only while this screen is focused and the app is in front, so
 * the sender is never told about messages nobody saw.
 *
 * FlatList requires `onViewableItemsChanged` and `viewabilityConfig` to keep
 * one identity across renders, so the callback reads everything through refs.
 */
export function useReadMarking(
  currentUserId: string,
  markAsRead: (messageId: number) => void,
) {
  const isFocused = useIsFocused();
  const [appActive, setAppActive] = useState(
    AppState.currentState === "active",
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setAppActive(state === "active"),
    );
    return () => subscription.remove();
  }, []);

  const latest = useRef({ isFocused, appActive, currentUserId, markAsRead });
  useEffect(() => {
    latest.current = { isFocused, appActive, currentUserId, markAsRead };
  });
  const viewableIds = useRef(new Set<number>());
  const lastMarked = useRef(0);
  const maybeMark = useRef(() => {
    if (!latest.current.isFocused || !latest.current.appActive) return;
    const newest = Math.max(0, ...viewableIds.current);
    if (newest > lastMarked.current) {
      lastMarked.current = newest;
      latest.current.markAsRead(newest);
    }
  }).current;

  // Viewability only fires on changes: re-check when focus or foreground returns.
  useEffect(() => {
    if (isFocused && appActive) maybeMark();
  }, [isFocused, appActive, maybeMark]);

  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 60 }).current;
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      viewableIds.current = new Set(
        viewableItems
          .map((token) => token.item as Message | undefined)
          .filter(
            (message): message is Message =>
              !!message &&
              message.id > 0 &&
              message.senderId !== latest.current.currentUserId,
          )
          .map((message) => message.id),
      );
      maybeMark();
    },
  ).current;

  return { viewabilityConfig, onViewableItemsChanged };
}
