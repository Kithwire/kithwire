"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback } from "react";

/** One query-string parameter of the current page (entity pages route by query). */
export function useSearchParam(name: string): string | undefined {
  const value = useSearchParams().get(name);
  return value === null || value === "" ? undefined : value;
}

/**
 * Replaces URL query parameters while preserving existing params (such as
 * `app`). Passing `undefined` or `""` removes a parameter.
 */
export function useReplaceSearchParams() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  return useCallback(
    (updates: Record<string, string | undefined>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        if (value === undefined || value === "") next.delete(key);
        else next.set(key, value);
      }
      const query = next.toString();
      router.replace(query === "" ? pathname : `${pathname}?${query}`);
    },
    [pathname, router, searchParams],
  );
}
