import React, { act, useEffect, useMemo, useRef } from "react";
import { create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReadMarking } from "../app/(chat)/chat/[channelId]/use-read-marking";

/** Stands in for the browser's IntersectionObserver; `show` reports elements on screen. */
class FakeIntersectionObserver {
  static current: FakeIntersectionObserver | undefined;
  readonly observed = new Set<Element>();
  constructor(
    private readonly callback: (entries: IntersectionObserverEntry[]) => void,
  ) {
    FakeIntersectionObserver.current = this;
  }
  observe(element: Element) {
    this.observed.add(element);
  }
  unobserve(element: Element) {
    this.observed.delete(element);
  }
  disconnect() {
    this.observed.clear();
  }
  show() {
    this.callback(
      [...this.observed].map(
        (target) =>
          ({ target, isIntersecting: true }) as IntersectionObserverEntry,
      ),
    );
  }
}

type Observe = ReturnType<typeof useReadMarking>;

/** Observes from its own effect, like the screen's message rows. */
function Row({ id, observe, unobserve }: { id: number } & Observe) {
  const element = useMemo(() => ({ dataset: {} }) as HTMLElement, []);
  useEffect(() => {
    observe(element, id);
    return () => unobserve(element);
  }, [element, id, observe, unobserve]);
  return null;
}

function List({
  ids,
  markAsRead,
}: {
  ids: number[];
  markAsRead: (id: number) => void;
}) {
  const listRef = useRef<HTMLElement | null>({} as HTMLElement);
  const marking = useReadMarking(listRef, markAsRead, () => true);
  return (
    <>
      {ids.map((id) => (
        <Row key={id} id={id} {...marking} />
      ))}
    </>
  );
}

beforeEach(() =>
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver),
);
afterEach(() => {
  vi.unstubAllGlobals();
  FakeIntersectionObserver.current = undefined;
});

describe("useReadMarking", () => {
  it("marks messages that were on the first render once they are on screen", () => {
    const marked: number[] = [];
    act(() => {
      create(<List ids={[3, 5]} markAsRead={(id) => marked.push(id)} />);
    });
    act(() => FakeIntersectionObserver.current?.show());
    expect(marked).toEqual([5]);
  });

  it("marks a newer message once and never goes back", () => {
    const marked: number[] = [];
    const markAsRead = (id: number) => marked.push(id);
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(<List ids={[5]} markAsRead={markAsRead} />);
    });
    act(() => FakeIntersectionObserver.current?.show());
    act(() =>
      renderer.update(<List ids={[2, 5, 8]} markAsRead={markAsRead} />),
    );
    act(() => FakeIntersectionObserver.current?.show());
    act(() => FakeIntersectionObserver.current?.show());
    expect(marked).toEqual([5, 8]);
  });
});
