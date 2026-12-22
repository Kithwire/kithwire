import { useCallback, useEffect, useRef } from "react";
import type { Message } from "@kithwire/chat-core";

/** Seen enough to count as read: half the row, or half the visible area. */
function isViewable(entry: IntersectionObserverEntry): boolean {
  if (!entry.isIntersecting) return false;
  if (entry.intersectionRatio >= 0.5) return true;
  const area = entry.rootBounds?.height ?? 0;
  return area > 0 && entry.intersectionRect.height >= area / 2;
}

/**
 * Reports which message rows are on screen to `onViewable`, after every
 * change, through an `IntersectionObserver`. Returns the ref each row's
 * element takes. Where no `IntersectionObserver` exists (server rendering,
 * test renderers), every rendered row counts as on screen.
 */
export function useViewableRows(
  messages: readonly Message[],
  onViewable: ((messages: readonly Message[]) => void) | undefined,
) {
  const latest = useRef(onViewable);
  const rows = useRef(
    new Map<string, { element: Element; message: Message }>(),
  );
  const pendingMessages = useRef(new Map<string, Message>());
  const refCallbacks = useRef(
    new Map<string, (element: Element | null) => void>(),
  );
  const onScreen = useRef(new Set<Element>());
  const observer = useRef<IntersectionObserver | null>(null);
  const observed = typeof IntersectionObserver !== "undefined";

  const report = useCallback(() => {
    const viewable: Message[] = [];
    for (const { element, message } of rows.current.values())
      if (onScreen.current.has(element)) viewable.push(message);
    latest.current?.(viewable);
  }, []);

  useEffect(() => {
    latest.current = onViewable;
  });

  useEffect(() => {
    if (!observed) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (isViewable(entry)) onScreen.current.add(entry.target);
          else onScreen.current.delete(entry.target);
        report();
      },
      { threshold: [0, 0.5, 1] },
    );
    observer.current = io;
    for (const { element } of rows.current.values()) io.observe(element);
    return () => {
      io.disconnect();
      observer.current = null;
      onScreen.current.clear();
    };
  }, [observed, report]);

  // A row on screen may change (a pending send acknowledged, a new page).
  useEffect(() => {
    if (observed) report();
    else latest.current?.(messages);
  }, [messages, observed, report]);

  return useCallback((key: string, message: Message) => {
    pendingMessages.current.set(key, message);
    const existing = rows.current.get(key);
    if (existing) existing.message = message;

    let callback = refCallbacks.current.get(key);
    if (!callback) {
      callback = (element: Element | null) => {
        const known = rows.current.get(key);
        if (known && known.element !== element) {
          observer.current?.unobserve(known.element);
          onScreen.current.delete(known.element);
          rows.current.delete(key);
        }
        if (!element) {
          refCallbacks.current.delete(key);
          pendingMessages.current.delete(key);
          return;
        }
        if (!known || known.element !== element)
          observer.current?.observe(element);
        const current = pendingMessages.current.get(key) ?? message;
        rows.current.set(key, { element, message: current });
      };
      refCallbacks.current.set(key, callback);
    }
    return callback;
  }, []);
}
