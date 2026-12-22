import { useCallback, useEffect, useRef, useState } from "react";
import { useIsomorphicLayoutEffect } from "../use-isomorphic-layout-effect";

const BOTTOM_THRESHOLD_PX = 50;

export function useScrollPosition(deps: unknown[], firstKey?: string) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const prevScrollHeight = useRef(0);
  const prevFirstKeyRef = useRef<string | undefined>(firstKey);
  const prevFirstChildRef = useRef<Element | null>(null);
  const wasAtBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const pinnedOffset = useRef<number | null>(null);

  const pinToBottom = useCallback((el: HTMLDivElement) => {
    el.scrollTop = el.scrollHeight;
    pinnedOffset.current = el.scrollTop;
  }, []);

  const syncScrollPosition = useCallback(() => {
    const el = containerRef.current;
    if (!el) return true;
    // An image can finish loading between a programmatic scroll and its
    // scroll event. Only a change in offset means the reader moved away.
    const nearBottom =
      el.scrollTop === pinnedOffset.current ||
      el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_THRESHOLD_PX;
    pinnedOffset.current = null;
    wasAtBottomRef.current = nearBottom;
    setAtBottom(nearBottom);
    return nearBottom;
  }, []);

  // Keep pinned readers stuck to the bottom when in-place updates (streaming
  // tokens, loaded images, expanded disclosures) grow content height without
  // changing the item count or message keys.
  useEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const el = containerRef.current;
      if (!el) return;
      if (wasAtBottomRef.current) pinToBottom(el);
      prevScrollHeight.current = el.scrollHeight;
    });
    // Draft growth and software keyboards can resize just the viewport.
    // Use the position before reflow, while a reader in history stays put.
    if (containerRef.current) observer.observe(containerRef.current);
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [pinToBottom]);

  // Preserve scroll position when prepending older messages, and stay pinned
  // to the bottom when new content arrives while already at the bottom.
  useIsomorphicLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const diff = el.scrollHeight - prevScrollHeight.current;
    const currentFirstChild = contentRef.current?.firstElementChild ?? null;
    const isPrepend =
      firstKey !== undefined
        ? prevFirstKeyRef.current !== undefined &&
          firstKey !== prevFirstKeyRef.current
        : prevFirstChildRef.current !== null &&
          currentFirstChild !== null &&
          currentFirstChild !== prevFirstChildRef.current;
    prevFirstKeyRef.current = firstKey;
    prevFirstChildRef.current = currentFirstChild;

    if (wasAtBottomRef.current) {
      pinToBottom(el);
    } else if (diff > 0 && isPrepend) {
      el.scrollTop += diff;
    }
    prevScrollHeight.current = el.scrollHeight;
  }, [...deps, firstKey, pinToBottom]);

  const scrollToBottom = useCallback(() => {
    const el = containerRef.current;
    if (el) pinToBottom(el);
    wasAtBottomRef.current = true;
    setAtBottom(true);
  }, [pinToBottom]);

  const isAtBottom = useCallback(() => wasAtBottomRef.current, []);

  return {
    containerRef,
    contentRef,
    scrollToBottom,
    isAtBottom,
    atBottom,
    syncScrollPosition,
  };
}
