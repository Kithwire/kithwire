import { cleanup, configure } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import { navigation } from "./helpers/navigation";

configure({ asyncUtilTimeout: 5000 });

// Outside Next there is no App Router; pages read and change the location
// through this stand-in.
vi.mock("next/navigation", () => {
  const router = {
    push: (url: string) => navigation.go(url),
    replace: (url: string) => navigation.go(url),
    back: () => undefined,
    forward: () => undefined,
    refresh: () => undefined,
    prefetch: () => undefined,
  };
  return {
    useRouter: () => router,
    usePathname: () =>
      useSyncExternalStore(
        navigation.subscribe,
        () => navigation.pathname,
        () => navigation.pathname,
      ),
    useSearchParams: () =>
      useSyncExternalStore(
        navigation.subscribe,
        () => navigation.search,
        () => navigation.search,
      ),
  };
});

// Base UI primitives need minimal JSDOM shims for pointer capture,
// scrolling, ResizeObserver, and matchMedia.
if (typeof Element !== "undefined") {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => undefined;
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => undefined;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }
}

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  });
}

beforeEach(() => navigation.reset());
afterEach(() => {
  cleanup();
  if (typeof document !== "undefined") {
    document.body.style.pointerEvents = "";
  }
});
