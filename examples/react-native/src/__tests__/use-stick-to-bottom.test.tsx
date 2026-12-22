import React, { act } from "react";
import type {
  FlatList,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { useStickToBottom } from "../screens/chat/use-stick-to-bottom";

const keyboard = vi.hoisted(() => ({
  addListener: vi.fn(),
  remove: vi.fn(),
}));
const platform = vi.hoisted(() => ({ OS: "ios" }));
vi.mock("react-native", () => ({ Keyboard: keyboard, Platform: platform }));

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  platform.OS = "ios";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mountList(animated = true) {
  const scrollToOffset = vi.fn();
  const ref = {
    current: { scrollToOffset, scrollToEnd: vi.fn() } as unknown as FlatList,
  };
  keyboard.addListener.mockReturnValue({ remove: keyboard.remove });
  let handlers!: ReturnType<typeof useStickToBottom>;
  function List() {
    handlers = useStickToBottom(ref, animated);
    return null;
  }
  act(() => {
    renderer = create(<List />);
  });
  return {
    handlers,
    scrollToOffset,
    layout: (height: number) =>
      handlers.onLayout({
        nativeEvent: { layout: { height } },
      } as LayoutChangeEvent),
    content: (height: number) => handlers.onContentSizeChange(390, height),
    showKeyboard: () => {
      const listener = keyboard.addListener.mock.calls.find(
        ([event]) => event === "keyboardDidShow",
      );
      expect(listener).toBeDefined();
      listener![1]();
    },
  };
}

it("waits for both measurements and follows late changes in row height", () => {
  const { content, layout, scrollToOffset } = mountList();
  content(1200);
  expect(scrollToOffset).not.toHaveBeenCalled();
  layout(700);
  expect(scrollToOffset).toHaveBeenLastCalledWith({
    offset: 500,
    animated: false,
  });
  content(1380);
  expect(scrollToOffset).toHaveBeenLastCalledWith({
    offset: 680,
    animated: true,
  });
  content(320);
  expect(scrollToOffset).toHaveBeenLastCalledWith({
    offset: 0,
    animated: true,
  });
});

it("realigns after the keyboard settles and removes its listener on unmount", () => {
  const { content, layout, scrollToOffset, showKeyboard } = mountList(false);
  layout(700);
  expect(scrollToOffset).not.toHaveBeenCalled();
  content(1200);
  expect(scrollToOffset).toHaveBeenLastCalledWith({
    offset: 500,
    animated: false,
  });
  layout(400);
  scrollToOffset.mockClear();
  showKeyboard();
  expect(scrollToOffset).toHaveBeenCalledExactlyOnceWith({
    offset: 800,
    animated: false,
  });
  layout(700);
  expect(scrollToOffset).toHaveBeenLastCalledWith({
    offset: 500,
    animated: false,
  });
  act(() => renderer?.unmount());
  renderer = undefined;
  expect(keyboard.remove).toHaveBeenCalledOnce();
});

it("keeps the reader in history until they scroll back to the end", () => {
  const { handlers, content, layout, scrollToOffset, showKeyboard } =
    mountList();
  const position = (y: number, contentHeight: number, viewportHeight: number) =>
    ({
      nativeEvent: {
        contentSize: { height: contentHeight },
        contentOffset: { y },
        layoutMeasurement: { height: viewportHeight },
      },
    }) as NativeSyntheticEvent<NativeScrollEvent>;
  layout(400);
  content(1600);
  scrollToOffset.mockClear();
  handlers.onScrollBeginDrag();
  handlers.onScrollEndDrag(position(1190, 1600, 400));
  handlers.onMomentumScrollEnd(position(150, 1600, 400));
  content(1800);
  layout(600);
  showKeyboard();
  expect(scrollToOffset).not.toHaveBeenCalled();
  handlers.onScrollBeginDrag();
  handlers.onScrollEndDrag(position(1200, 1800, 600));
  content(2000);
  expect(scrollToOffset).toHaveBeenCalledExactlyOnceWith({
    offset: 1400,
    animated: true,
  });
});

it("keeps the iOS status-bar jump in history across a prepend, then resumes on return", () => {
  const { content, layout, handlers, scrollToOffset, showKeyboard } =
    mountList();
  const event = (height: number, y: number) =>
    ({
      nativeEvent: {
        contentSize: { height },
        contentOffset: { y },
        layoutMeasurement: { height: 700 },
      },
    }) as NativeSyntheticEvent<NativeScrollEvent>;
  layout(700);
  content(5700);
  scrollToOffset.mockClear();
  handlers.onScrollToTop(event(5700, 0));
  content(11100);
  showKeyboard();
  content(11200);
  expect(scrollToOffset).not.toHaveBeenCalled();
  handlers.onScrollBeginDrag();
  handlers.onScrollEndDrag(event(11200, 10500));
  content(11300);
  expect(scrollToOffset).toHaveBeenCalledExactlyOnceWith({
    offset: 10600,
    animated: true,
  });
});

it("retries a clamped Android resize without pulling a reader out of history", () => {
  platform.OS = "android";
  const request = vi.fn((_callback: () => void) => 42);
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const { handlers, layout, content, scrollToOffset, showKeyboard } =
    mountList();
  expect(handlers.scrollEventThrottle).toBeLessThanOrEqual(16);
  layout(700);
  content(1600);
  // On Android the keyboard event can precede the smaller native viewport.
  showKeyboard();
  layout(420);
  layout(400);
  expect(request).toHaveBeenCalledOnce();
  scrollToOffset.mockClear();
  request.mock.calls[0]![0]();
  expect(scrollToOffset).toHaveBeenCalledExactlyOnceWith({
    offset: 1200,
    animated: false,
  });

  layout(360);
  handlers.onScrollBeginDrag();
  scrollToOffset.mockClear();
  request.mock.calls[1]![0]();
  expect(scrollToOffset).not.toHaveBeenCalled();
  layout(320);
  expect(request).toHaveBeenCalledTimes(2);
});
