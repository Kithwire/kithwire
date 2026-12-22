import type {
  FlatList,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";
import { Keyboard, Platform } from "react-native";
import { type RefObject, useCallback, useEffect, useRef } from "react";

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

const isNearBottom = ({ nativeEvent }: ScrollEvent) =>
  nativeEvent.contentSize.height -
    nativeEvent.contentOffset.y -
    nativeEvent.layoutMeasurement.height <
  80;

/**
 * FlatList props that follow new content while the reader is at the bottom.
 * Only a reader's drag, fling or status-bar tap stops following. Measurement and
 * programmatic scrolls do not, since cards and images may still be growing.
 */
export function useStickToBottom<T>(
  listRef: RefObject<FlatList<T> | null>,
  animated: boolean,
) {
  const atBottom = useRef(true);
  const dragging = useRef(false);
  const userMomentum = useRef(false);
  const viewport = useRef(0);
  const content = useRef(0);
  // scrollToEnd estimates unmeasured rows. Follow the native measurements
  // as mixed-height rows settle and the keyboard resizes the list.
  const follow = useCallback(
    (animate: boolean) => {
      if (!atBottom.current || !viewport.current || !content.current) return;
      userMomentum.current = false;
      listRef.current?.scrollToOffset({
        offset: Math.max(0, content.current - viewport.current),
        animated: animate,
      });
    },
    [listRef],
  );
  const resizeFrame = useKeyboardFollow(follow);
  return {
    onLayout: ({ nativeEvent }: LayoutChangeEvent) => {
      const retry =
        Platform.OS === "android" &&
        nativeEvent.layout.height < viewport.current;
      viewport.current = nativeEvent.layout.height;
      // Android can clamp this scroll to the previous native viewport while
      // adjustResize is committing. Recheck the latest measurements next frame.
      if (retry && atBottom.current && resizeFrame.current === null) {
        resizeFrame.current = requestAnimationFrame(() => {
          resizeFrame.current = null;
          if (!dragging.current) follow(false);
        });
      }
      follow(false);
    },
    onContentSizeChange: (_width: number, height: number) => {
      content.current = height;
      follow(animated);
    },
    onScrollBeginDrag: () => {
      dragging.current = true;
      userMomentum.current = true;
      atBottom.current = false;
    },
    onScroll: (event: ScrollEvent) => {
      if (dragging.current) atBottom.current = isNearBottom(event);
    },
    onScrollEndDrag: (event: ScrollEvent) => {
      dragging.current = false;
      atBottom.current = isNearBottom(event);
    },
    // A status-bar tap scrolls to the start without a drag or fling.
    onScrollToTop: (event: ScrollEvent) => {
      userMomentum.current = false;
      atBottom.current = isNearBottom(event);
    },
    onMomentumScrollEnd: (event: ScrollEvent) => {
      if (!userMomentum.current) return;
      userMomentum.current = false;
      atBottom.current = isNearBottom(event);
    },
    // Android can drop the last scroll event of a fling at 100 ms, leaving
    // FlatList viewability (and the read receipt) one message behind.
    scrollEventThrottle: Platform.OS === "android" ? 16 : 100,
  };
}

function useKeyboardFollow(follow: (animated: boolean) => void) {
  const resizeFrame = useRef<number | null>(null);
  // The native scroll view can clamp an offset during the keyboard animation.
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () => follow(false));
    return () => {
      shown.remove();
      if (resizeFrame.current !== null) {
        cancelAnimationFrame(resizeFrame.current);
        resizeFrame.current = null;
      }
    };
  }, [follow]);
  return resizeFrame;
}
