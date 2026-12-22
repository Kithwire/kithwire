import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocalization } from "../../localization/provider";
import { ScrollToBottomButton } from "../ScrollToBottomButton";
import { UnreadCount } from "../UnreadCount";
import { useScrollPosition } from "./useScrollPosition";

interface Props {
  children: ReactNode;
  onLoadPrevious?: () => void;
  messageCount: number;
  /** Stable sender-qualified keys of visible message rows, oldest to newest. */
  messageKeys?: readonly string[];
  /** Stable identifier of the first rendered row; changes when older history prepends. */
  firstKey?: string;
  /** Stable identifier of the newest message; changes when new messages append. */
  latestKey?: string;
  label?: string;
  className?: string;
}

export function InfiniteList({
  children,
  onLoadPrevious,
  messageCount,
  messageKeys,
  firstKey,
  latestKey,
  label,
  className,
}: Props) {
  const strings = useLocalization();
  const effectiveLatestKey = latestKey ?? messageKeys?.at(-1);
  const {
    containerRef,
    contentRef,
    scrollToBottom,
    isAtBottom,
    atBottom,
    syncScrollPosition,
  } = useScrollPosition([messageCount, effectiveLatestKey], firstKey);
  const [unreadCount, setUnreadCount] = useState(0);
  const prevLatestKeyRef = useRef(effectiveLatestKey);
  const prevCountRef = useRef(messageCount);
  const seenKeysRef = useRef<Set<string>>(new Set(messageKeys ?? []));
  const lastTailKeyRef = useRef<string | undefined>(messageKeys?.at(-1));

  const handleScroll = useCallback(() => {
    const nearBottom = syncScrollPosition();
    if (nearBottom) {
      setUnreadCount(0);
      if (messageKeys) {
        for (const key of messageKeys) seenKeysRef.current.add(key);
        lastTailKeyRef.current = messageKeys.at(-1);
      }
    }
    const el = containerRef.current;
    if (!el || !onLoadPrevious) return;
    if (el.scrollTop < 100) onLoadPrevious();
  }, [onLoadPrevious, containerRef, syncScrollPosition, messageKeys]);

  useEffect(() => {
    if (messageKeys !== undefined) {
      if (isAtBottom()) {
        for (const key of messageKeys) seenKeysRef.current.add(key);
        lastTailKeyRef.current = messageKeys.at(-1);
        setUnreadCount(0);
        return;
      }
      const seen = seenKeysRef.current;
      // Find the first previously seen visible message in the current list.
      // Unseen keys BEFORE firstSeenIndex are prepended older history; unseen
      // keys AFTER firstSeenIndex are new arrivals — even when inserted before
      // trailing pending or failed sends.
      let firstSeenIndex = -1;
      for (let i = 0; i < messageKeys.length; i++) {
        if (seen.has(messageKeys[i]!)) {
          firstSeenIndex = i;
          break;
        }
      }
      let newArrivals = 0;
      const startIndex =
        firstSeenIndex !== -1
          ? firstSeenIndex + 1
          : seen.size > 0
            ? 0
            : messageKeys.length;
      for (let i = startIndex; i < messageKeys.length; i++) {
        if (!seen.has(messageKeys[i]!)) {
          newArrivals += 1;
        }
      }
      for (const key of messageKeys) seen.add(key);
      lastTailKeyRef.current = messageKeys.at(-1);
      if (newArrivals > 0) {
        setUnreadCount((count) => count + newArrivals);
      }
      return;
    }

    const prevKey = prevLatestKeyRef.current;
    const prevCount = prevCountRef.current;
    prevLatestKeyRef.current = effectiveLatestKey;
    prevCountRef.current = messageCount;

    if (isAtBottom()) {
      setUnreadCount(0);
      return;
    }
    const appended =
      effectiveLatestKey !== undefined
        ? prevKey !== undefined && effectiveLatestKey !== prevKey
        : messageCount > prevCount;
    if (appended) {
      const delta = Math.max(1, messageCount - prevCount);
      setUnreadCount((count) => count + delta);
    }
  }, [messageCount, messageKeys, effectiveLatestKey, isAtBottom]);

  const handleJumpToBottom = useCallback(() => {
    setUnreadCount(0);
    if (messageKeys) {
      for (const key of messageKeys) seenKeysRef.current.add(key);
      lastTailKeyRef.current = messageKeys.at(-1);
    }
    scrollToBottom();
  }, [scrollToBottom, messageKeys]);

  return (
    <div className="kithwire-infinite-list-wrap">
      <div
        ref={containerRef}
        role="log"
        tabIndex={0}
        aria-live="polite"
        aria-label={label ?? strings.MESSAGE_LIST}
        onScroll={handleScroll}
        data-testid="infinite-list"
        className={["kithwire-infinite-list-1", className]
          .filter(Boolean)
          .join(" ")}
      >
        <div
          ref={contentRef}
          data-testid="infinite-list-content"
          className="kithwire-infinite-list-content"
        >
          {children}
        </div>
      </div>
      {!atBottom && (
        <div className="kithwire-scroll-jump">
          {unreadCount > 0 ? (
            <UnreadCount count={unreadCount} onClick={handleJumpToBottom} />
          ) : (
            <ScrollToBottomButton visible onClick={handleJumpToBottom} />
          )}
        </div>
      )}
    </div>
  );
}
