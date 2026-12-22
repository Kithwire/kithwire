import { type RefObject, useCallback, useEffect, useRef } from "react";

const isDocumentVisible = () =>
  typeof document !== "undefined" && document.visibilityState === "visible";

/**
 * Marks read the newest message from someone else that is at least 60% on
 * screen while the page is visible, so a long scrollback stays unread until
 * it is actually scrolled into view. Rows call `observe` from their effects.
 */
export function useReadMarking(
  listRef: RefObject<HTMLElement | null>,
  markAsRead: (messageId: number) => void,
  isPageVisible: () => boolean = isDocumentVisible,
) {
  const observerRef = useRef<IntersectionObserver | null>(null);
  const visibleIds = useRef(new Set<number>());
  const lastMarked = useRef(0);
  const latest = useRef({ markAsRead, isPageVisible });
  useEffect(() => {
    latest.current = { markAsRead, isPageVisible };
  });

  const maybeMark = useCallback(() => {
    if (!latest.current.isPageVisible()) return;
    const newest = Math.max(0, ...visibleIds.current);
    if (newest > lastMarked.current) {
      lastMarked.current = newest;
      latest.current.markAsRead(newest);
    }
  }, []);

  // Rows' effects run before this component's, so the observer is created on
  // first use rather than in an effect here: rows present on the first render
  // would otherwise never be observed.
  const observer = useCallback((): IntersectionObserver | null => {
    if (observerRef.current) return observerRef.current;
    const root = listRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return null;
    observerRef.current = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = Number((entry.target as HTMLElement).dataset["messageId"]);
          if (!Number.isFinite(id) || id <= 0) continue;
          if (entry.isIntersecting) visibleIds.current.add(id);
          else visibleIds.current.delete(id);
        }
        maybeMark();
      },
      { root, threshold: 0.6 },
    );
    return observerRef.current;
  }, [listRef, maybeMark]);

  useEffect(() => {
    const ids = visibleIds.current;
    return () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      ids.clear();
    };
  }, []);

  // IntersectionObserver does not refire on visibilitychange: a tab brought
  // back with messages already in view would otherwise wait for a scroll.
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", maybeMark);
    return () => document.removeEventListener("visibilitychange", maybeMark);
  }, [maybeMark]);

  const observe = useCallback(
    (element: HTMLElement, messageId: number) => {
      const current = observer();
      if (!current) return;
      element.dataset["messageId"] = String(messageId);
      current.observe(element);
    },
    [observer],
  );
  const unobserve = useCallback((element: HTMLElement) => {
    observerRef.current?.unobserve(element);
    visibleIds.current.delete(Number(element.dataset["messageId"]));
  }, []);

  return { observe, unobserve };
}
