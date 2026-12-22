import { useEffect, useLayoutEffect } from "react";

/** Uses `useLayoutEffect` in browsers and falls back to `useEffect` during SSR. */
export const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;
